# Sub Lab — HQ

Ruang kerja agensi Sub Lab: banyak client, tiap client punya proyek, kanban, papan pesan, dan jadwal sendiri.

- `index.html` — tampilan (statis).
- `worker/worker.js` — server API (Cloudflare Worker + database D1): akun, undangan, hak akses per client, data, gambar.

Hanya akun yang dibuat atau diundang pemilik yang bisa masuk, dan tiap akun hanya melihat client yang diizinkan.

Uji lokal: `npx wrangler dev --local --port 8787` di folder `worker`, lalu sajikan folder ini di port 8766.
