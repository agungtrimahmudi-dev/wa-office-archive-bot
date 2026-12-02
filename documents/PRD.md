# PRD — Arsip Dokumentasi WhatsApp Kantor

Versi 0.5 — 2 Desember 2026. Penyesuaian kontrak kategori `.SHPB`, struktur folder `Kategori → Bulan → Nama Akun WA`, penentuan bulan dari caption/metadata, dan penamaan file dari caption berdasarkan ACC pemilik proyek.
Referensi eksekusi: [MVP.md](./MVP.md).
Menggantikan v0.1: H.K/H.K 1 bukan lagi model kategori; fallback merge berdasarkan waktu dibatalkan.

## 1. Tujuan dan batas persetujuan

Arsip foto dari grup WhatsApp ke Google Drive kantor, berdasarkan kategori yang dikelola admin melalui Google Sheets, dengan keterlacakan pengirim, waktu, album/batch dan file tujuan.

Sebelum membuat, mengedit, memindahkan, membagikan atau menghapus resource Google kantor, agen wajib menyampaikan rincian target/tindakan dan menunggu ACC eksplisit Agung. Login dan persetujuan desain bukan izin tulis umum. Sebelum upload otomatis diaktifkan, cakupan izin harus disepakati: grup, folder, jenis operasi dan data uji/produksi. Di luar cakupan tetap meminta ACC baru.

Revisi ini hanya mengubah PRD.md dan MVP.md lokal. Implementasi, pairing, ingest, pengiriman WA, operasi Google serta deploy merupakan checkpoint berikutnya, bukan bagian izin revisi dokumen.

## 2. Identitas dan status terverifikasi

| Elemen | Nilai / status |
|---|---|
| WA bot | 081234567890 / 6281234567890 |
| Google kantor | arsip.bot@example.org |
| Grup uji | sipaling ngoding; JID belum diverifikasi |
| Runtime | Laptop terlebih dahulu; VPS setelah lulus pengujian dan ACC |
| Stack rencana | Node.js, Baileys, SQLite, Drive API v3, Sheets API v4 |
| OAuth | Satu client Desktop app; akun kantor dan refresh token terverifikasi |
| Credential privat | C:/path/to/credentials/ di luar repository |
| ID resource lokal | config/workspace.json |

Resource yang sudah dibuat lewat API, diperiksa dan diterima Agung:
- Root Arsip Dokumentasi Kantor: `ZYf1FNPuBT2HPTFjg_k5JYGhExdC505W`.
- Subfolder kategori HK, VHTS, SHPB, SHP, HPB.
- Spreadsheet Konfigurasi Bot Dokumentasi Kantor: `koaSGBgRw83B660OAw92eJwul7TfQ9vY`.
- Tab Kategori dan Pengaturan; lima kategori awal terverifikasi melalui read-back.
- Spreadsheet terverifikasi dimiliki akun kantor dan berada di root tersebut.

Penerimaan resource ini bukan izin membuat resource berikutnya. Bot kantor sudah dipairing dan sudah menerima metadata album nyata. Upload foto terbukti untuk satu album `.SHP` dua foto ke `UJI_INTEGRASI_01` dengan md5, ukuran dan jumlah file terverifikasi lewat GET. Sinkronisasi kategori runtime terbukti untuk snapshot valid. Receiver kini menerima kelima kategori dan menempatkan tiap album di folder induk kategorinya sendiri, tetapi baru `.SHP` yang pernah diuji ke Drive kantor sungguhan; empat kategori lain masih terbatas pada suite lokal. Notifikasi otomatis, foto tunggal mandiri dan retensi otomatis belum terbukti. Script autentikasi/setup bukan implementasi bot pengarsipan.

## 3. Kontrak kiriman petugas

1. Untuk beberapa foto satu dokumentasi: pilih seluruh foto lalu kirim sekali sebagai satu album.
2. Foto tunggal diterima sebagai batch mandiri.
3. Kode diberikan pada caption salah satu foto, atau melalui pesan reply ke foto.
4. Kode sebagai pesan biasa tanpa reply tidak diterapkan ke foto sebelumnya.
5. Foto dikirim satu per satu berarti batch terpisah; masing-masing memerlukan caption/reply. Tidak ada merge karena waktu berdekatan.
6. Lokasi saja bukan pengganti kode. Kiriman tanpa format benar ditahan dan petugas diberi pemberitahuan untuk melengkapi lewat reply.
7. Notifikasi satu kali per batch teridentifikasi setelah waktu tunggu; bukan per foto album. Waktu dan redaksi final menunggu keputusan.

Contoh redaksi usulan: “Foto ini belum memiliki kode dokumentasi. Balas foto ini dengan kode, contoh .SHP. Untuk beberapa foto dalam satu dokumentasi, pilih dan kirim sekaligus sebagai satu album.”

## 4. Domain dan pemisahan batch

- Album: satu aksi kirim beberapa foto; asosiasinya wajib dibuktikan dari event protokol nyata, bukan tampilan UI atau timer.
- Batch: unit arsip dengan ID unik; satu album terverifikasi atau satu foto mandiri.
- Pengirim: identitas akun WA dari metadata; nama kontak hanya label tampilan.
- Kategori: identitas stabil dari Sheets; keyword dapat berubah.
- Penjelasan: sisa teks setelah kode, terpisah dari kategori/pengirim.
- Instruction: caption atau reply eksplisit dengan key sumber dan target.

Invarian:
- Dua pengirim dengan `.HK 1.1` tetap dua batch.
- Pengirim sama mengirim dua album dengan caption dan jam sama tetap dua batch.
- Waktu dan nama membantu audit/penamaan, bukan satu-satunya identitas atau alasan merge.
- Album key divalidasi bersama grup dan pengirim; satu batch tidak mencampur pengirim.
- Timer hanya menunggu kelengkapan album/kode, bukan menetapkan keanggotaan.
- Reply berlaku ke seluruh album hanya jika asosiasinya terbukti. Tanpa asosiasi, target yang pasti hanya foto yang dibalas.
- Indikasi album yang tidak lengkap/ambigu ditahan untuk review, bukan dianggap lengkap.

## 5. Parser

Format `.KODE penjelasan opsional`. Token pertama cocok utuh, case-insensitive, dengan keyword aktif di Sheets; wajib titik dan dipisah whitespace dari penjelasan. Simpan teks asli dan penjelasan asli untuk audit.

| Input | Kategori | Penjelasan/hasil |
|---|---|---|
| .HK | HK | Kosong |
| .hk zoom | HK | zoom |
| .HK 1.1 | HK | 1.1 |
| .HPB Minggu kedua | HPB | Minggu kedua |
| .HK1 | — | Tidak dikenal, bukan HK |
| Lokasi pelabuhan | — | Format belum lengkap |

Keyword awal `.HK`, `.VHTS`, `.SHPB`, `.SHP`, `.HPB`. Tidak ada substring match, penebakan kategori dari lokasi, atau anggapan angka setelah kode adalah kategori baru.
Kategori berbeda pada satu batch menghasilkan CAPTION_CONFLICT. Penjelasan yang bertentangan ditahan untuk review sampai alur koreksi disepakati; jangan overwrite diam-diam.

## 6. Administrasi kategori melalui Sheets

Kolom tab Kategori: ID Kategori, Keyword, Nama Kategori, Folder Drive ID, Aktif, Catatan.

- Create: admin menambah ID stabil unik, keyword dan folder tujuan yang valid.
- Read: admin membuka Sheets, bot membaca melalui API.
- Update: edit keyword/nama/tujuan berlaku bagi batch baru tanpa deploy ulang.
- Delete: nonaktifkan kategori; arsip dan riwayat lama tetap ada. Menghapus baris bukan perintah menghapus Drive.
- ID kategori bukan nomor baris dan tidak berubah karena sort/rename. Mekanisme perlindungan kolom belum diterapkan.
- Bot runtime hanya membaca konfigurasi; penambahan baris tidak otomatis mengizinkan pembuatan folder.

Sinkronisasi berkala tanpa restart (60 detik usulan awal, belum final). Validasi snapshot utuh: kolom wajib, ID unik, keyword satu token bertitik dan unik case-insensitive, status valid, target folder dapat diakses dan sesuai batas tujuan yang disetujui.
Snapshot invalid ditolak; cache valid terakhir persisten tetap digunakan. Tanpa cache valid, tahan routing. Kesalahan harus terlihat bagi admin; kanal notifikasi belum dipilih.
Saat batch siap enqueue, simpan versi/hash konfigurasi, category_id, keyword, nama dan folder tujuan. Retry tetap memakai snapshot itu agar edit admin tidak memindahkan antrean lama diam-diam. Rerun setup tidak boleh menimpa edit admin.

## 7. Functional requirements

### FR-01 Ingress
Hanya pesan baru dari JID allowlist; nama grup bukan key otorisasi. Persistenkan source key komposit, grup, sender, timestamp sumber/penerimaan, caption/instruction, MIME, album parent dan quoted key relevan. Dedup media dan reply. View-once, history otomatis, video, audio dan dokumen di luar MVP.

### FR-02 Album
Spike versi library terpilih harus memeriksa field seperti albumMessage, expectedImageCount dan messageAssociation/MEDIA_ALBUM/parentMessageKey pada event nyata. Keberadaan type tidak membuktikan penerimaan runtime. Tangani parent/child, caption dan reply out-of-order, expected count bila terbukti reliabel, serta media terlambat/tidak lengkap. Tidak ada fallback time-buffer merge.

### FR-03 Reply
Resolusi berdasarkan quoted key di grup yang sama, bukan kiriman terakhir. Reply sebelum target disimpan sebagai unresolved instruction. Baseline hanya instruksi untuk kiriman sendiri; izin admin lintas-pengirim perlu keputusan sebelum diaktifkan. Target tidak dikenal/asing tidak diterapkan. Batch selesai tidak dikategorikan ulang atau diupload ulang diam-diam.

### FR-04 Format belum lengkap
Tahan tanpa kode, kode tidak aktif/tidak dikenal atau lokasi saja. Beri kesempatan reply, lalu satu pemberitahuan terdedup per batch. Persistenkan outbox/notifikasi untuk replay/restart; hasil kirim yang tidak pasti perlu rekonsiliasi sesuai kemampuan transport, bukan klaim exactly-once tanpa bukti. Teks percakapan biasa tidak ditanggapi sebagai error format. Pengiriman nyata memerlukan ACC.

### FR-05 Routing dan penamaan
Gunakan root dan category folder ID eksplisit. Validasi tujuan terhadap batas yang disetujui; jangan mencari nama global untuk routing. Folder kategori baru dan operasi eksternal memerlukan izin sesuai bagian 1.
Struktur arsip yang disetujui: `<Kategori> → <Bulan> → <Nama Akun WA> → <File Foto>`.
- **Folder Bulan (`Januari`–`Desember`):** ditentukan dari nama bulan Indonesia pada caption/reply jika tepat satu nama bulan disebut; jika tidak ada atau lebih dari satu bulan berbeda disebut, gunakan bulan dari `sourceAt` pada zona waktu `Asia/Makassar` (WITA). Catatan kebijakan: folder bulan tanpa tahun mengasumsikan pergantian root folder per tahun dikelola terpisah agar arsip lintas tahun tidak tercampur.
- **Folder Nama Akun WA:** memprioritaskan pemetaan resmi pada tab opsional `Anggota` di Sheets (pencocokan nomor WA atau `@lid`); jika tidak terdaftar, otomatis memakai nama profil WA (`pushName`) yang disanitasi, dengan cadangan terakhir nomor WA atau kode pendek pengirim bila `pushName` kosong atau hanya simbol. Nama akun dibekukan pada batch saat siap arsip agar replay tidak bergeser saat profil berubah.
- **Pembuatan subfolder berjenjang:** bot berhak membuat atau memakai ulang subfolder `<Bulan>` dan `<Nama Akun WA>` secara idempoten hanya di dalam folder kategori terverifikasi di bawah `root_folder_id`.
- **Nama file foto:** `<YYYY-MM-DD>_<deskripsi-caption-tersanitasi>_<urut3>.<ext>` (zona waktu `Asia/Makassar`, ekstensi sesuai MIME/file nyata). Bila caption tidak memiliki penjelasan, gunakan `<KATEGORI>_<YYYY-MM-DD>_<id-batch-pendek>_<urut3>.<ext>`. Jika nama file sudah ada di folder akun tersebut, tambahkan pembeda unik deterministik agar kiriman sebelumnya tidak tertimpa atau ditolak.
Tidak membuat public share atau menghapus/memindah file lama otomatis.

### FR-06 Reliability
Persistenkan metadata/state sebelum efek eksternal. Constraint unik source key dan satu media ke satu batch. Simpan file ID, ukuran dan checksum bila ada. Rekonsiliasi hasil timeout sebelum retry file maupun folder menggunakan identitas deterministik/`appProperties` milik batch pada folder tujuan bersama. Retry error sementara terbatas dengan backoff/jitter. Restart melanjutkan state tanpa mengulang upload terkonfirmasi. COMPLETED mensyaratkan seluruh media wajib dikonfirmasi remote. Retensi temp disepakati sebelum cleanup.

### FR-07 Audit/review
CLI/DB export minimal menampilkan batch, sender, waktu, jumlah, raw instruction, kategori, penjelasan, metode grouping, config snapshot, reason dan file ID. Koreksi manual mencatat aktor/waktu/nilai lama-baru. Rahasiakan token/session/raw media dan nomor lengkap pada log umum. Review lokal, tanpa folder review Google tambahan tanpa ACC.
Reason minimal: NO_CODE, UNKNOWN_CODE, DISABLED_CODE, CAPTION_CONFLICT, DESCRIPTION_CONFLICT, UNRESOLVED_REPLY, UNAUTHORIZED_INSTRUCTION, AMBIGUOUS_GROUPING, INCOMPLETE_ALBUM, MISSING_MEDIA, DOWNLOAD_ERROR, CONFIG_INVALID, DRIVE_AUTH_ERROR, DRIVE_UPLOAD_ERROR, WRITE_NOT_APPROVED.

## 8. Model data konseptual

- messages: source key unik, grup, sender, timestamps, caption, MIME, album parent, quoted key, batch ID.
- instructions: source key unik, actor, sumber CAPTION/REPLY, target key, raw text, hasil parse, status resolusi.
- batches: ID unik, grup/sender, label sender snapshot, album parent opsional, ALBUM/SINGLE_IMAGE, expected count, status/reason, penjelasan, timestamps, folder batch, snapshot kategori/tujuan/config.
- media_uploads: source key unik, batch, sequence, temp path, MIME/hash, file ID, status/attempt/error redacted.
- config_snapshots/categories: hash/versi, waktu validasi, cache valid terakhir; keyed by category_id stabil.
- notification_outbox dan audit_events: status kirim/dedup, transisi, aktor, alasan, perubahan.

State konseptual: COLLECTING / WAITING_CODE / PENDING_REVIEW → READY → UPLOADING → COMPLETED. Gate izin sebelum operasi eksternal. FAILED_RETRYABLE mempertahankan snapshot; FAILED_FINAL membutuhkan tindakan operator. Detail transisi final saat implementasi.

## 9. Acceptance criteria

| ID | Skenario | Hasil wajib |
|---|---|---|
| AC-01 | Album 5 foto, satu .SHP | Satu batch lengkap SHP |
| AC-02 | Reply .HK zoom ke anggota album | HK + zoom pada album terverifikasi |
| AC-03 | Reply foto tunggal | Hanya target, tanpa merge tetangga |
| AC-04 | Dua pengirim .HK 1.1 bersamaan | Dua batch |
| AC-05 | Sender sama, dua album identik pada menit sama | Dua batch |
| AC-06 | Lima foto satu per satu | Batch terpisah, kode tidak menyebar |
| AC-07 | Caption hilang/lokasi saja | Menunggu kode dan pemberitahuan terdedup |
| AC-08 | .HK1/nonaktif | Ditahan, bukan match HK |
| AC-09 | .HPB Minggu kedua | HPB + penjelasan utuh |
| AC-10 | .SHP teks tanpa reply | Tidak diterapkan ke foto sebelumnya |
| AC-11 | Parent/media/reply out-of-order | Resolusi persisten, tanpa complete palsu |
| AC-12 | Konflik atau reply lintas-pengirim | Ditahan sesuai kebijakan |
| AC-13 | Replay/restart | Tidak ada upload ganda pada suite; notifikasi direkonsiliasi/dedup |
| AC-14 | Drive timeout setelah sukses remote | Rekonsiliasi file dan folder sebelum retry |
| AC-15 | Edit konfigurasi valid | Batch baru berubah, antrean lama tetap snapshot |
| AC-16 | Sheets gagal/snapshot cacat/target di luar batas | Cache valid terakhir; tanpa cache tahan routing |
| AC-17 | Grup di luar allowlist | Tidak diarsipkan/notifikasi |
| AC-18 | Belum ACC tulis Google | Tidak menulis meski OAuth valid |
| AC-19 | Download parsial gagal | Bukan COMPLETED |
| AC-20 | Kategori dinonaktifkan/dihapus dari Sheets | Arsip lama tetap |

Target pilot (bukan hasil teruji): nol campur batch/pengirim dan nol duplikasi pada suite; seluruh media album lengkap pada dataset terkontrol ikut; kasus ambigu ditahan; >=95% batch valid selesai pada koneksi sehat. Uji nyata memerlukan izin data/tujuan terpisah.

## 10. Tahapan dan keputusan terbuka

1. Review dokumen lokal dan ACC implementasi.
2. Parser/config/state dan tes fixture lokal tanpa WA/Google write.
3. ACC pairing/ingest terbatas dan spike metadata di grup uji, setelah verifikasi JID.
4. Tetapkan parameter serta cakupan izin sebelum vertical slice.
5. ACC pesan uji dan operasi Google, lalu end-to-end terbatas.
6. Reliability/pilot, review hasil, lalu ACC migrasi VPS.

Belum final: versi Baileys dan metadata nyata; waktu tunggu/tenggat reply; batas media/retensi; template nama/zona waktu/sumber nama; daftar admin dan hak reply lintas-pengirim; koreksi batch selesai/caption edit; notifikasi dan interval sync; mekanisme ID kategori; pemisahan folder uji/produksi serta cakupan upload; target VPS/backup/rollback.
OAuth status Testing dapat membatasi refresh token sekitar tujuh hari untuk scope ini; selesaikan pengaturan sebelum produksi. Satu client/token dapat dimigrasikan; bukan jaminan token tidak akan dicabut/kedaluwarsa. Hentikan instance WA laptop sebelum menjalankan sesi yang sama di VPS.

## 11. Definition of Done

- [ ] Dokumen dan keputusan pengubah perilaku mendapat ACC.
- [~] Metadata album nyata terbukti — terbatas pada album `.SHP` ke Drive kantor; empat kategori lain lulus di suite lokal tetapi belum pernah terarsip nyata.
- [~] Caption/reply/penjelasan dan isolasi grup/sender/album lulus — lulus di suite lokal termasuk lima kategori dan satu album nyata; dataset multi-pengirim nyata belum diuji.
- [~] Larangan merge timer dan konfigurasi/cache/snapshot lulus — diuji di suite; konfigurasi invalid di produksi belum dipicu. Foto tunggal mandiri sudah menjadi batch `SINGLE_IMAGE` dan lulus di suite lokal; ke Drive kantor belum pernah sebagai kiriman nyata.
- [ ] Restart, retry, rekonsiliasi, notifikasi dan audit lulus — rekonsiliasi Drive dan audit sudah ada. Unduhan lokal kini dicoba ulang otomatis maksimal tiga kali per foto, kegagalan permanen langsung final, dan album yang terhenti karena restart dipulihkan saat start lalu bisa dihidupkan lagi dengan mengirim ulang fotonya. Notifikasi foto tanpa kode kini dijadwalkan ke outbox persisten satu kali per batch, dikutipkan ke fotonya, dibatalkan bila kodenya datang lebih dulu, dan hanya terkirim dengan izin `WA_SEND` yang eksplisit; fitur ini mati secara bawaan dan belum pernah mengirim pesan nyata. Retry tahap Drive belum ada.
- [x] End-to-end di target disetujui menghasilkan file IDs nyata — dua file di `UJI_INTEGRASI_01`, md5 dan ukuran terverifikasi.
- [x] Credential/session terpisah dari profil pribadi dan tidak masuk repo/log — auth di luar repo, `data/` dan `.hermes/` di-ignore.
- [ ] Migrasi VPS hanya setelah hasil pilot dan ACC.

Status: setup Google terverifikasi dan diterima. Arsip berjalan end-to-end untuk sampel terbatas dengan bukti remote dan acknowledgement terkirim. Receiver menerima kelima kategori dengan folder induk dan prefiks per kategori, tetapi arsip nyata ke Drive kantor baru `.SHP`. Foto tunggal tanpa album parent kini menjadi batch mandiri dan lulus di suite lokal. Unduhan lokal yang gagal sementara dicoba ulang otomatis dengan batas tiga kali per foto, dan album yang terhenti karena restart dipulihkan saat start. Notifikasi foto tanpa kode sudah dijadwalkan, dikutipkan dan dibatalkan sesuai kontrak, tetapi mati secara bawaan dan belum pernah terkirim. Cakupan penuh PRD belum selesai: lebih dari satu album per tanggal ke Drive sungguhan, foto tunggal ke Drive kantor sebagai kiriman nyata, notifikasi nyata ke grup, retry tahap Drive dan retensi otomatis masih terbuka. Token OAuth kantor kedaluwarsa pada 17 November 2026, sehingga jalur office GET tidak dapat dijalankan sampai otorisasi ulang.

