// Sub Lab HQ — API (Cloudflare Worker + D1)
const ORIGINS = ['https://fourlipa.github.io', 'http://localhost:8766', 'http://127.0.0.1:8766'];
const PAL = ['#0e0e0e', '#6b1f33', '#7a8a66', '#8a6a52', '#b5677a', '#5f7f9e', '#a8853f', '#3b3336'];
const DAY = 864e5;
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rid = (n = 16) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function pbk(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, k, 256));
}
class E extends Error { constructor(s, m) { super(m); this.s = s; } }
const bad = (m, s = 400) => { throw new E(s, m); };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE,name TEXT,hash TEXT,salt TEXT,role TEXT,color TEXT,active INTEGER DEFAULT 1,created INTEGER)`,
  `CREATE TABLE IF NOT EXISTS sessions(th TEXT PRIMARY KEY,uid TEXT,exp INTEGER)`,
  `CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,name TEXT,tagline TEXT,color TEXT,style TEXT,version INTEGER,data TEXT,created INTEGER)`,
  `CREATE TABLE IF NOT EXISTS access(cid TEXT,uid TEXT,PRIMARY KEY(cid,uid))`,
  `CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY,cid TEXT,type TEXT,data BLOB,uid TEXT,at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS invites(th TEXT PRIMARY KEY,clients TEXT,note TEXT,by TEXT,exp INTEGER)`,
  `CREATE TABLE IF NOT EXISTS fails(k TEXT PRIMARY KEY,n INTEGER,at INTEGER)`
];
let ready = false;

const vName = s => { s = String(s ?? '').trim(); if (!s || s.length > 40) bad('Nama wajib diisi (maksimal 40 huruf).'); return s; };
const vUser = s => { s = String(s ?? '').trim().toLowerCase(); if (!/^[a-z0-9._-]{3,30}$/.test(s)) bad('ID harus 3–30 karakter: huruf, angka, titik, strip.'); return s; };
const vPass = s => { s = String(s ?? ''); if (s.length < 8 || s.length > 200) bad('Kata sandi minimal 8 karakter.'); return s; };
const vColor = s => /^#[0-9a-f]{6}$/i.test(s || '') ? s : PAL[0];
const vStyle = s => s === 'editorial' ? 'editorial' : 'modern';
const vText = (s, n) => String(s ?? '').trim().slice(0, n);

function starter() {
  const mk = (id, name, desc, c, cols) => ({ id, name, desc, color: PAL[c], lists: cols.map((n, i) => ({ id: id + '-' + i, name: n, todos: [] })), messages: [], events: [] });
  return { activity: [], projects: [
    mk('konten', 'Content Lab', 'Dapur ide set.on. Dari konsep, shooting, sampai tayang.', 1, ['Ide Liar', 'Digarap', 'Siap Tayang', 'Sudah Tayang']),
    mk('iklan', 'Ads Engine', 'Mesin iklan: budget masuk, kreatif jalan, angka naik.', 3, ['Brief', 'Kreatif', 'Live', 'Evaluasi']),
    mk('pengiriman', 'Ship It', 'Dari gudang ke tangan pelanggan. Cepat, rapi, tanpa drama.', 5, ['Siap Kirim', 'Di Jalan', 'Sampai', 'Retur']),
    mk('kol', 'KOL Squad', 'Wajah-wajah yang bikin set.on jadi omongan.', 4, ['Incaran', 'Nego', 'Deal', 'Sudah Posting']),
    mk('strategi', 'War Room', 'Arah, target, dan langkah besar berikutnya.', 2, ['Ide Besar', 'Direncanakan', 'Dijalankan', 'Tuntas'])] };
}

async function handle(req, env) {
  const DB = env.DB, url = new URL(req.url), path = url.pathname.replace(/\/+$/, ''), m = req.method, seg = path.split('/').filter(Boolean);
  if (!ready) { await DB.batch(SCHEMA.map(s => DB.prepare(s))); ready = true; }
  const q = (sql, ...a) => DB.prepare(sql).bind(...a);
  const body = async () => { try { return await req.json(); } catch (e) { bad('Permintaan tidak valid.'); } };
  const now = Date.now();

  // gambar: tautan acak yang tidak bisa ditebak
  if (m === 'GET' && seg[0] === 'img' && seg[1]) {
    const r = await q('SELECT type,data FROM images WHERE id=?', seg[1]).first();
    if (!r) return new Response('Not found', { status: 404 });
    return new Response(new Uint8Array(r.data), { headers: { 'content-type': r.type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
  }
  if (seg[0] !== 'api') return json({ error: 'Tidak ditemukan.' }, 404);

  const newSession = async uid => { const t = rid(32); await q('INSERT INTO sessions(th,uid,exp) VALUES(?,?,?)', await sha(t), uid, now + 30 * DAY).run(); return t; };
  const mkUser = async (name, username, password, role) => {
    name = vName(name); username = vUser(username); password = vPass(password);
    if (await q('SELECT 1 FROM users WHERE username=?', username).first()) bad('ID itu sudah dipakai.', 409);
    const id = rid(8), salt = rid(16), n = (await q('SELECT COUNT(*) n FROM users').first()).n;
    await q('INSERT INTO users(id,username,name,hash,salt,role,color,active,created) VALUES(?,?,?,?,?,?,?,1,?)', id, username, name, await pbk(password, salt), salt, role, PAL[(n + 1) % PAL.length], now).run();
    return id;
  };
  const setAccess = async (uid, cids) => {
    const all = new Set((await q('SELECT id FROM clients').all()).results.map(r => r.id));
    const st = [q('DELETE FROM access WHERE uid=?', uid)];
    [...new Set(Array.isArray(cids) ? cids : [])].filter(c => all.has(c)).forEach(c => st.push(q('INSERT INTO access(cid,uid) VALUES(?,?)', c, uid)));
    await DB.batch(st);
  };

  const R = seg.slice(1).join('/');
  const count = (await q('SELECT COUNT(*) n FROM users').first()).n;

  // ---- publik ----
  if (R === 'setup' && m === 'POST') {
    if (count) bad('Sudah disiapkan.', 403);
    const b = await body(), id = await mkUser(b.name, b.username, b.password, 'owner');
    await q('INSERT INTO clients(id,name,tagline,color,style,version,data,created) VALUES(?,?,?,?,?,1,?,?)', rid(8), 'set.on label', 'Your daily style.', '#6b1f33', 'editorial', JSON.stringify(starter()), now).run();
    return json({ token: await newSession(id) });
  }
  if (R === 'login' && m === 'POST') {
    const b = await body(), username = String(b.username ?? '').trim().toLowerCase(), k = 'u:' + username;
    const f = await q('SELECT n,at FROM fails WHERE k=?', k).first();
    if (f && f.n >= 8 && now - f.at < 15 * 60e3) bad('Terlalu banyak percobaan. Coba lagi 15 menit lagi.', 429);
    const u = await q('SELECT * FROM users WHERE username=? AND active=1', username).first();
    if (!u || (await pbk(String(b.password ?? ''), u.salt)) !== u.hash) {
      await q('INSERT INTO fails(k,n,at) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=CASE WHEN ?-at>900000 THEN 1 ELSE n+1 END,at=?', k, now, now, now).run();
      bad('ID atau kata sandi salah.', 401);
    }
    await q('DELETE FROM fails WHERE k=?', k).run();
    return json({ token: await newSession(u.id) });
  }
  if (seg[1] === 'pub' && seg[2] && seg.length === 3 && m === 'GET') {
    const c = await q('SELECT name,tagline,color,style FROM clients WHERE id=?', seg[2]).first();
    if (!c) bad('Client tidak ditemukan.', 404);
    return json(c);
  }
  if (seg[1] === 'invites' && seg[2] && seg.length <= 4 && (m === 'GET' || (m === 'POST' && seg[3] === 'accept'))) {
    const inv = await q('SELECT * FROM invites WHERE th=? AND exp>?', await sha(seg[2]), now).first();
    if (!inv) bad('Undangan tidak berlaku atau sudah dipakai.', 404);
    const raw = JSON.parse(inv.clients || '[]'), asOwner = raw[0] === '@owner', cids = asOwner ? [] : raw;
    if (m === 'GET') {
      const names = cids.length ? (await q(`SELECT name FROM clients WHERE id IN (${cids.map(() => '?').join(',')})`, ...cids).all()).results.map(r => r.name) : [];
      return json({ clients: names, owner: asOwner });
    }
    const b = await body(), id = await mkUser(b.name, b.username, b.password, asOwner ? 'owner' : 'member');
    await setAccess(id, cids);
    await q('DELETE FROM invites WHERE th=?', inv.th).run();
    return json({ token: await newSession(id) });
  }

  // ---- perlu login ----
  const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const me = tok ? await q('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.th=? AND s.exp>? AND u.active=1', await sha(tok), now).first() : null;
  if (R === 'me' && m === 'GET' && !count) return json({ setup: true });
  if (!me) bad('Silakan masuk.', 401);
  const owner = me.role === 'owner', needOwner = () => { if (!owner) bad('Hanya pemilik yang bisa melakukan ini.', 403); };
  const myClients = async () => (await (owner ? q('SELECT id,name,tagline,color,style,version FROM clients ORDER BY created')
    : q('SELECT c.id,c.name,c.tagline,c.color,c.style,c.version FROM clients c JOIN access a ON a.cid=c.id WHERE a.uid=? ORDER BY c.created', me.id)).all()).results;
  const can = async cid => { const c = await q('SELECT id FROM clients WHERE id=?', cid).first(); if (!c) bad('Client tidak ditemukan.', 404); if (!owner && !(await q('SELECT 1 FROM access WHERE cid=? AND uid=?', cid, me.id).first())) bad('Anda tidak punya akses ke client ini.', 403); };

  if (R === 'me' && m === 'GET') {
    const cl = await myClients();
    const users = (await q('SELECT id,name,color,role FROM users WHERE active=1 ORDER BY created').all()).results;
    const acc = (await q('SELECT cid,uid FROM access').all()).results;
    cl.forEach(c => { c.members = users.filter(u => u.role === 'owner' || acc.some(a => a.cid === c.id && a.uid === u.id)).map(u => ({ id: u.id, name: u.name, color: u.color })); });
    return json({ user: { id: me.id, name: me.name, username: me.username, role: me.role, color: me.color }, clients: cl });
  }
  if (R === 'versions' && m === 'GET') return json(Object.fromEntries((await myClients()).map(c => [c.id, c.version])));
  if (R === 'logout' && m === 'POST') { await q('DELETE FROM sessions WHERE th=?', await sha(tok)).run(); return json({ ok: true }); }
  if (R === 'password' && m === 'POST') {
    const b = await body();
    if ((await pbk(String(b.old ?? ''), me.salt)) !== me.hash) bad('Kata sandi lama salah.', 403);
    const salt = rid(16);
    await DB.batch([q('UPDATE users SET hash=?,salt=? WHERE id=?', await pbk(vPass(b.new), salt), salt, me.id), q('DELETE FROM sessions WHERE uid=? AND th<>?', me.id, await sha(tok))]);
    return json({ ok: true });
  }

  // ---- data client ----
  if (seg[1] === 'clients' && seg[2] && seg[3] === 'data') {
    await can(seg[2]);
    if (m === 'GET') { const c = await q('SELECT version,data FROM clients WHERE id=?', seg[2]).first(); return json({ version: c.version, data: JSON.parse(c.data) }); }
    if (m === 'PUT') {
      const b = await body();
      if (!b.data || !Array.isArray(b.data.projects)) bad('Data tidak valid.');
      const s = JSON.stringify(b.data);
      if (s.length > 1500000) bad('Data client ini sudah terlalu besar.', 413);
      const r = await q('UPDATE clients SET data=?,version=version+1 WHERE id=? AND version=?', s, seg[2], b.version | 0).run();
      if (!r.meta.changes) return json({ error: 'Data sudah diubah orang lain.' }, 409);
      return json({ version: (b.version | 0) + 1 });
    }
  }
  if (seg[1] === 'clients' && seg[2] && seg[3] === 'images' && m === 'POST') {
    await can(seg[2]);
    const type = (req.headers.get('content-type') || '').split(';')[0];
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) bad('Jenis gambar tidak didukung.');
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 1500000) bad('Gambar terlalu besar.', 413);
    const id = rid(16);
    await q('INSERT INTO images(id,cid,type,data,uid,at) VALUES(?,?,?,?,?,?)', id, seg[2], type, buf, me.id, now).run();
    return json({ id });
  }

  // ---- khusus pemilik ----
  if (seg[1] === 'clients' && seg[2] && seg[3] === 'access' && m === 'PUT') {
    needOwner();
    const b = await body();
    if (!(await q('SELECT id FROM clients WHERE id=?', seg[2]).first())) bad('Client tidak ditemukan.', 404);
    const ok = new Set((await q("SELECT id FROM users WHERE role<>'owner'").all()).results.map(r => r.id));
    const us = [...new Set(Array.isArray(b.users) ? b.users : [])].filter(u => ok.has(u));
    await DB.batch([q('DELETE FROM access WHERE cid=?', seg[2]), ...us.map(u => q('INSERT INTO access(cid,uid) VALUES(?,?)', seg[2], u))]);
    return json({ ok: true });
  }
  if (seg[1] === 'clients' && !seg[3]) {
    needOwner();
    if (m === 'POST' && !seg[2]) {
      const b = await body(), id = rid(8), name = vName(b.name);
      await q('INSERT INTO clients(id,name,tagline,color,style,version,data,created) VALUES(?,?,?,?,?,1,?,?)', id, name, vText(b.tagline, 120), vColor(b.color), vStyle(b.style), JSON.stringify({ projects: [], activity: [] }), now).run();
      return json({ id });
    }
    if (m === 'PATCH' && seg[2]) { const b = await body(); await q('UPDATE clients SET name=?,tagline=?,color=?,style=? WHERE id=?', vName(b.name), vText(b.tagline, 120), vColor(b.color), vStyle(b.style), seg[2]).run(); return json({ ok: true }); }
    if (m === 'DELETE' && seg[2]) { await DB.batch([q('DELETE FROM clients WHERE id=?', seg[2]), q('DELETE FROM access WHERE cid=?', seg[2]), q('DELETE FROM images WHERE cid=?', seg[2])]); return json({ ok: true }); }
  }
  if (seg[1] === 'users') {
    needOwner();
    if (m === 'GET' && !seg[2]) {
      const acc = (await q('SELECT cid,uid FROM access').all()).results;
      const us = (await q('SELECT id,name,username,role,color,active FROM users ORDER BY created').all()).results;
      return json(us.map(u => ({ ...u, clients: acc.filter(a => a.uid === u.id).map(a => a.cid) })));
    }
    if (m === 'POST' && !seg[2]) { const b = await body(), owner = b.role === 'owner', id = await mkUser(b.name, b.username, b.password, owner ? 'owner' : 'member'); await setAccess(id, owner ? [] : b.clients); return json({ id }); }
    const u = seg[2] && await q('SELECT * FROM users WHERE id=?', seg[2]).first();
    if (!u) bad('Akun tidak ditemukan.', 404);
    if (m === 'PATCH') {
      const b = await body(), st = [];
      if (b.name !== undefined) st.push(q('UPDATE users SET name=? WHERE id=?', vName(b.name), u.id));
      if (b.password) { const salt = rid(16); st.push(q('UPDATE users SET hash=?,salt=? WHERE id=?', await pbk(vPass(b.password), salt), salt, u.id), q('DELETE FROM sessions WHERE uid=?', u.id)); }
      if (b.active !== undefined && u.role !== 'owner') { st.push(q('UPDATE users SET active=? WHERE id=?', b.active ? 1 : 0, u.id)); if (!b.active) st.push(q('DELETE FROM sessions WHERE uid=?', u.id)); }
      if (st.length) await DB.batch(st);
      if (b.clients !== undefined && u.role !== 'owner') await setAccess(u.id, b.clients);
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      if (u.role === 'owner') bad('Akun pemilik tidak bisa dihapus.', 403);
      await DB.batch([q('DELETE FROM users WHERE id=?', u.id), q('DELETE FROM sessions WHERE uid=?', u.id), q('DELETE FROM access WHERE uid=?', u.id)]);
      return json({ ok: true });
    }
  }
  if (seg[1] === 'invites') {
    needOwner();
    if (m === 'GET' && !seg[2]) return json((await q('SELECT th,clients,note,exp FROM invites WHERE exp>? ORDER BY exp', now).all()).results.map(i => { const c = JSON.parse(i.clients), o = c[0] === '@owner'; return { id: i.th, clients: o ? [] : c, owner: o, note: i.note, exp: i.exp }; }));
    if (m === 'POST' && !seg[2]) {
      const b = await body(), t = rid(24);
      const all = new Set((await q('SELECT id FROM clients').all()).results.map(r => r.id));
      await q('INSERT INTO invites(th,clients,note,by,exp) VALUES(?,?,?,?,?)', await sha(t), JSON.stringify(b.role === 'owner' ? ['@owner'] : (Array.isArray(b.clients) ? b.clients : []).filter(c => all.has(c))), vText(b.note, 80), me.id, now + 7 * DAY).run();
      return json({ token: t });
    }
    if (m === 'DELETE' && seg[2]) { await q('DELETE FROM invites WHERE th=?', seg[2]).run(); return json({ ok: true }); }
  }
  return json({ error: 'Tidak ditemukan.' }, 404);
}

export default {
  async fetch(req, env) {
    const o = req.headers.get('origin'), cors = ORIGINS.includes(o) ? { 'access-control-allow-origin': o, 'vary': 'origin', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-max-age': '86400' } : {};
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let res;
    try { res = await handle(req, env); }
    catch (e) { res = e instanceof E ? json({ error: e.message }, e.s) : (console.error(e), json({ error: 'Terjadi kesalahan di server.' }, 500)); }
    const out = new Response(res.body, res);
    for (const k in cors) out.headers.set(k, cors[k]);
    return out;
  }
};
