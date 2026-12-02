# MVP — Arsip Dokumentasi WhatsApp Kantor

Versi 0.4 — 23 November 2026. Status runtime disinkronkan dengan hasil implementasi; isi spesifikasi tidak berubah.
Spesifikasi utama: [PRD.md](./PRD.md).

## 1. Kontrak yang disepakati

- Satu dokumentasi multi-foto dikirim sekali sebagai album; foto tunggal juga diterima.
- Caption salah satu foto atau reply eksplisit ke foto memakai `.KODE penjelasan opsional`.
- Kode awal dari Sheets: `.HK`, `.VHTS`, `.SHPB`, `.SHP`, `.HPB`.
- `.HK 1.1` berarti kategori HK dan penjelasan 1.1; `.HPB Minggu kedua` berarti HPB dan penjelasan Minggu kedua.
- Token kode cocok utuh dan case-insensitive; `.HK1` bukan HK.
- Teks kode tanpa reply tidak diarahkan ke foto sebelumnya.
- Lokasi saja/format salah ditahan dan petugas diberi petunjuk reply, setelah waktu tunggu yang disepakati.
- Foto dikirim satu per satu adalah batch terpisah. Fallback merge timer dihapus.
- Dua pengirim dengan caption sama, atau dua album sender sama pada waktu sama, tetap batch berbeda.

## 2. Scope P0

| Kemampuan | Definisi selesai |
|---|---|
| WA ingress | Pesan baru dari JID allowlist, tanpa history otomatis |
| Album | Keanggotaan dibuktikan dari metadata nyata; menangani out-of-order dan incomplete |
| Foto tunggal | Batch mandiri tanpa merge foto tetangga |
| Caption/reply | Target berdasarkan source/quoted key; reply album hanya jika asosiasi terbukti |
| Parsing | Token kode + penjelasan, raw text disimpan, konflik ditahan |
| Sheets | Admin CRUD langsung; bot membaca konfigurasi valid berkala tanpa restart |
| Config resilience | Validasi snapshot, cache persisten, error terlihat, tanpa cache tahan routing |
| Routing | ID folder eksplisit dalam batas disetujui; snapshot tujuan pada batch |
| Delivery | SQLite persisten, dedup, retry terbatas, rekonsiliasi file/folder saat timeout |
| Notifikasi | Format belum lengkap: satu pemberitahuan per batch teridentifikasi, dedup persisten |
| Audit/review | CLI/DB export untuk status, alasan, instruksi, config dan file IDs |
| Approval gate | Penulisan Google/pesan uji hanya sesuai ACC cakupan eksplisit |

Di luar MVP: dashboard web, AI/OCR, tebakan kategori dari lokasi/gambar, media selain foto, view-once, arsip historis otomatis, sinkronisasi dua arah, public sharing, dan penghapusan file lama otomatis.

## 3. Konfigurasi admin

Tab Kategori: ID Kategori, Keyword, Nama Kategori, Folder Drive ID, Aktif, Catatan.

Admin menambah/mengedit baris untuk kategori baru/perubahan; menonaktifkan sebagai soft delete. ID stabil bukan nomor baris. Penjelasan bebas tetap berasal dari caption, bukan didaftarkan satu per satu.
Bot memvalidasi snapshot utuh: ID/keyword unik, keyword bertitik satu token, field/status valid dan target folder dalam cakupan izin. Snapshot cacat ditolak dan cache valid terakhir tetap dipakai. Tanpa cache valid, tahan routing.
Interval sinkronisasi 60 detik masih usulan. Batch antrean menyimpan snapshot kategori/folder sehingga retry tidak berpindah tujuan ketika admin mengedit Sheets.
Kategori baru tidak memicu pembuatan folder tanpa izin. Bot runtime tidak menulis ulang konfigurasi admin. Proteksi kolom ID belum diterapkan.

## 4. Alur pemrosesan

1. Validasi grup dan dedup pesan/instruksi.
2. Persistenkan metadata gambar atau reply.
3. Kelompokkan menurut grup + sender + parent album terverifikasi; foto mandiri memakai batch sendiri.
4. Resolusi caption/reply ke target; unresolved reply ditahan dan dapat diproses setelah target tiba.
5. Parse kode dan penjelasan; konflik/format belum lengkap masuk waiting/review.
6. Tunggu kelengkapan album/kesempatan kode. Timer bukan dasar merge.
7. Jika format belum lengkap, jadwalkan pemberitahuan sesuai izin dan aturan anti-spam.
8. Saat batch valid siap enqueue, bekukan snapshot kategori/config/tujuan.
9. Periksa izin tulis; jika belum ada, hentikan sebelum operasi Google.
10. Buat/rekonsiliasi subfolder batch lalu upload/rekonsiliasi setiap foto.
11. COMPLETED hanya setelah semua file dikonfirmasi; cleanup mengikuti retensi yang disetujui.

Struktur folder yang disetujui: `<Kategori> → <Bulan (Januari–Desember)> → <Nama Akun WA> → <File>`.
Nama file memakai `<YYYY-MM-DD>_<penjelasan-caption-tersanitasi>_<urut3>.<ext>` (atau `<KATEGORI>_<YYYY-MM-DD>_<id-batch-pendek>_<urut3>.<ext>` jika penjelasan kosong). Penamaan akun memakai tab opsional `Anggota` di Sheets atau fallback otomatis `pushName` profil WA ter-sanitasi.
Keunikan internal tetap memakai batch ID penuh dan `appProperties`, bukan nama file semata.
Baseline reply untuk kiriman sendiri; hak admin lintas-pengirim dan koreksi batch selesai belum diaktifkan.

## 5. Status setup dan batas kerja

- Nomor bot 6281234567890; Google arsip.bot@example.org.
- Grup uji sipaling ngoding; JID terverifikasi dan tersimpan privat di `data/probe/config.json`, tidak didokumentasikan di sini.
- OAuth client Desktop app dan refresh token kantor sudah terverifikasi, disimpan di luar repo pada C:/path/to/credentials/.
- Root Arsip Dokumentasi Kantor dan subfolder HK/VHTS/SHPB/SHP/HPB sudah dibuat dan diterima pengguna.
- Spreadsheet Konfigurasi Bot Dokumentasi Kantor (tab Kategori/Pengaturan) sudah dibuat; lima kategori terverifikasi melalui API.
- Root ID: `ZYf1FNPuBT2HPTFjg_k5JYGhExdC505W`.
- Spreadsheet ID: `koaSGBgRw83B660OAw92eJwul7TfQ9vY`.
- config/workspace.json menyimpan ID resource; script setup bukan runtime bot.
- Pairing selesai dan sesi tersimpan. Receiver menerima metadata album dan reply nyata, mengunduh media, lalu mengarsipkan satu album `.SHP` dua foto ke folder `UJI_INTEGRASI_01` (ID `mGJX41_ww5t6Rmw5E3tCke8Wgp6hXacj`) dengan md5 dan ukuran terverifikasi lewat GET independen.
- Reaction dan reply konfirmasi sukses terkirim ke grup kantor dengan send ID tersimpan.
- Sinkronisasi kategori runtime terbukti lewat `--check-config`: snapshot Sheets dan lima folder kategori diverifikasi dengan GET.
- Receiver menerima kelima kategori (`.HK`, `.VHTS`, `.SHPB`, `.SHP`, `.HPB`) selama aktif di Sheets, dan menempatkan tiap album di folder induk kategorinya dengan nama berprefiks kategori. Penempatan per kategori terbukti di suite lokal; ke Drive kantor sungguhan baru `.SHP`.
- Belum terbukti: album lebih dari satu pada tanggal yang sama ke Drive sungguhan, foto tunggal mandiri ke Drive kantor, notifikasi terkirim nyata tanpa kode, retry otomatis tahap Drive, supervisor proses dan retensi otomatis. Foto tunggal mandiri sendiri sudah berjalan dan terbukti di suite lokal. Unduhan lokal kini dicoba ulang otomatis maksimal tiga kali per foto dan album yang terhenti karena restart pulih saat fotonya dikirim ulang. Notifikasi foto tanpa kode sudah dijadwalkan satu kali per batch, dikutipkan ke fotonya dan dibatalkan bila kodenya datang lebih dulu, tetapi mati secara bawaan sehingga belum pernah mengirim pesan.

Setiap perubahan Google kantor harus dijelaskan dahulu lalu mendapat ACC eksplisit. OAuth bukan izin tulis. Sebelum upload otomatis, sepakati grup, folder, operasi dan data yang diizinkan; di luar cakupan wajib ACC baru. Penerimaan folder yang sudah ada bukan izin membuat tambahan.
Revisi dokumen ini tidak menjalankan WA, API Google, upload atau deploy.

## 6. Roadmap dengan checkpoint

1. Review PRD/MVP dan ACC implementasi lokal.
2. Implementasi parser/config/state beserta fixture tests lokal tanpa efek eksternal.
3. ACC pairing/ingest → spike metadata album/reply pada grup uji dan versi Baileys terpilih.
4. Review hasil spike dan putuskan parameter/izin yang terbuka.
5. ACC pesan uji dan cakupan Google write → vertical slice ke tujuan uji yang disetujui.
6. Uji replay, restart, timeout, retry, config invalid dan dua pengirim/album identik.
7. Pilot laptop, review hasil, lalu ACC deploy/migrasi VPS.

Satu OAuth client/token dapat dipakai saat migrasi; Desktop app menunjukkan alur login awal, bukan kewajiban runtime laptop. Status Testing OAuth dapat membatasi umur refresh token sekitar tujuh hari untuk scope ini; selesaikan sebelum produksi. Saat migrasi, hentikan WA laptop sebelum VPS memakai sesi sama.

## 7. Skenario wajib dan kriteria selesai

Rincian AC-01 sampai AC-20 ada pada PRD. Minimal:
- Album satu caption dan reply ke album terarsip lengkap.
- Reply foto tunggal hanya memengaruhi target; teks tanpa reply tidak diterapkan.
- Dua pengirim .HK 1.1 dan dua album sender sama tetap terpisah.
- Foto satu-per-satu tidak digabung; lokasi saja mendapat alur pelengkapan.
- .HK1/nonaktif ditolak, .HPB Minggu kedua mempertahankan penjelasan.
- Konflik/album tidak lengkap/reply tidak sah ditahan.
- Config invalid/offline memakai cache; batch lama tidak berubah tujuan.
- Replay/restart dan timeout tidak menimbulkan duplikasi pada suite; hasil kirim tidak pasti tidak dianggap berhasil pasti.
- Grup di luar allowlist dan mode tanpa ACC tidak menghasilkan efek eksternal terlarang.
- COMPLETED punya file ID seluruh media wajib; notifikasi dan audit dapat ditelusuri.

Target pilot, bukan jaminan: nol campur batch/pengirim dan nol duplikasi di suite terdefinisi; seluruh media album lengkap pada dataset terkontrol ikut; kasus ambigu ditahan; >=95% batch valid selesai pada koneksi sehat.

## 8. Keputusan masih terbuka

Versi Baileys dan metadata aktual; waktu tunggu/tenggat reply; batas jumlah/ukuran media; retensi; template nama/zona waktu/sumber nama; daftar admin/hak lintas-pengirim; koreksi caption/batch selesai; kanal notifikasi dan interval sync; pemisahan tujuan uji/produksi serta cakupan tulis; pengaturan OAuth produksi; target VPS/backup/rollback.
Jangan mengubah parameter eksperimen menjadi keputusan final tanpa ACC.

Status akhir: setup Google terverifikasi; arsip `.SHP` sudah berjalan end-to-end untuk sampel terbatas dengan bukti remote. Notifikasi foto tanpa kode sudah tersambung ke receiver tetapi mati secara bawaan, jadi belum pernah terkirim ke grup. Cakupan PRD penuh (lima kategori, album tak terbatas per hari, foto tunggal mandiri, notifikasi nyata, retry, retensi otomatis) belum selesai dan belum dinyatakan lulus uji.

