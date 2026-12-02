# AGENTS.md

Konteks kerja untuk agen yang membuka repositori ini. Baca seluruh berkas ini
sebelum mengusulkan rencana atau menulis kode.

---

## 1. Pembagian peran

Dua agen bekerja pada repositori ini, dan batasnya tegas:

| Peran | Tugas | Tidak melakukan |
|---|---|---|
| **Planning** (Antigravity) | Membaca keadaan, menyusun rencana, memecah pekerjaan, menetapkan urutan dan kriteria lulus | Menulis kode produksi, menjalankan perintah yang menyentuh Drive/WhatsApp, commit |
| **Eksekusi** (agen coding) | Menulis kode, menjalankan tes, membuktikan hasil, commit setelah ACC | Mengubah kontrak PRD, memutuskan kebijakan, menyentuh akun Google |

Rencana dari peran Planning adalah masukan, bukan izin. Setiap perubahan yang
menyentuh Drive, Sheets, atau WhatsApp tetap memerlukan ACC eksplisit dari
pemilik proyek, terlepas dari siapa yang merencanakannya.

**Yang berwenang memutuskan hanya pemilik proyek.** Termasuk: jumlah album per
hari, waktu tunggu notifikasi, apakah notifikasi dinyalakan, rotasi kredensial,
dan siapa yang memberi izin OAuth.

---

## 2. Apa proyek ini

Bot pengarsip dokumentasi WhatsApp kantor. Petugas mengirim foto ke grup
WhatsApp dengan kode kategori di caption; bot mengunduh fotonya, memverifikasi
byte-nya secara lokal, lalu mengarsipkannya ke folder Google Drive kantor
sesuai kategori. Setiap album menjadi satu folder Drive sendiri.

Kontrak perilaku ada di `documents/PRD.md`. Batas pilot ada di
`documents/MVP.md`. Keduanya adalah **kontrak**, bukan catatan bebas.

```
WhatsApp (Baileys) → receiver Node → verifikasi lokal → worker Python → Drive
```

Bahasa antarmuka, dokumentasi, dan commit: **Indonesia**.

---

## 3. Keadaan nyata saat AGENTS.md ini ditulis

Jangan mengandalkan ingatan; periksa ulang dengan perintah di §9.

| Hal | Nilai |
|---|---|
| Git | cabang `main`, **tanpa remote**, tidak pernah di-push |
| Commit terakhir | `649c31b Tagih kiriman tanpa kode sekali per batch` |
| Node | v22.23.2 (`engines: >=22.13 <23`) |
| Python | 3.11.16 di `C:/Users/agungtm/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe` |
| Suite | **132 lulus Node**, **26 lulus Python** |
| Kredensial | `C:/path/to/credentials/` — **di luar repositori** |
| Database produksi | `data/local-pilot/state.sqlite` (di-ignore git) |

Balapan yang sudah terbukti dengan eksekusi nyata: satu album `.SHP` dua foto ke
folder `UJI_INTEGRASI_01`, md5 + ukuran terverifikasi lewat GET.

Yang **belum** terbukti dan jangan diklaim: empat kategori lain (`.HK`,
`.VHTS`, `.SPHB`, `.HPB`) ke Drive kantor sungguhan, foto tunggal sebagai
kiriman nyata ke Drive kantor, notifikasi terkirim nyata ke grup, retry tahap
Drive, supervisor proses, retensi otomatis.

---

## 4. Peta berkas

```
documents/PRD.md          kontrak perilaku + acceptance criteria
documents/MVP.md          batas pilot, ringkas
README.md                 cara jalan, batas, riwayat checkpoint
config/workspace.json     ID folder Drive per kategori + blok notifications
scripts/local_pilot.mjs   CLI receiver: satu-satunya titik masuk operasional
scripts/google_pilot.py   jembatan GET-only ke Google (tanpa tulis)
scripts/drive_pilot.py    worker tulis Drive
scripts/google_auth.py    consent OAuth, memverifikasi akun sebelum menyimpan
src/core.js               state SQLite, jobs/outbox, gerbang izin
src/local-pilot.js        antrean album, unduh, verifikasi
src/pilot-scope.js        satu-satunya tempat memutuskan album boleh diarsip
src/pilot-drive.js        batas tulis Drive, satu panggilan per album
src/pilot-notify.js       penagihan foto tanpa kode
src/pilot-retention.js    karantina, tidak pernah menghapus
src/pilot-success.js      reaction + balasan kutipan setelah arsip
src/album-naming.js       nama folder <KATEGORI>_<tanggal>_<awalan batch>
```

Direktori yang tidak boleh dibaca sebagai kode produksi: `data/` (data nyata,
di-ignore), `.hermes/` (laporan checkpoint, di-ignore), `test/.scratch/` (kerja
sementara, di-ignore).

---

## 5. Kontrak izin — bagian yang paling mudah dilanggar

Tidak ada operasi eksternal yang boleh terjadi tanpa grant eksplisit di memori.

`Core.approve(grant)` menuntut bentuk yang lengkap:

```js
{ actor, reference, groups: [], folders: [], operations: [] }
```

Grant hilang saat proses berhenti; receiver menerapkannya ulang setiap start.

| Operasi | Diperlukan untuk |
|---|---|
| `ARCHIVE` | menulis ke Drive |
| `WA_SEND` | mengirim pesan WhatsApp |

Aturan yang sudah ditegakkan dan tidak boleh dilonggarkan:

- Grant `WA_SEND` **tidak** membuka `ARCHIVE`, dan sebaliknya.
- Penerimaan folder yang sudah ada bukan izin membuat folder baru.
- OAuth bukan izin tulis. Token hanya membuktikan akun, bukan persetujuan
  operasi.
- Notifikasi mati secara bawaan. `enabled: true` saja tidak cukup: tanpa
  `approved_by` dan `approval_reference` terisi, hasilnya `APPROVAL_REQUIRED`
  dan tidak ada yang dikirim.
- Album yang ditahan `DRIVE_REVIEW_REQUIRED` atau `PENDING_REVIEW` hanya boleh
  lanjut lewat `--reconcile` eksplisit, tidak pernah dicoba ulang diam-diam.

Ringkasan keputusan yang boleh diarsipkan ada di `src/pilot-scope.js`. Jangan
menyalin aturan itu ke tempat lain; empat salinan aturan yang sama pernah
menyebabkan foto diunduh dulu baru ditolak.

---

## 6. Invarian yang tidak boleh dilanggar

1. **Uang dan kuota dihabiskan sekali.** Jangan menjalankan ulang unduhan atau
   panggilan Google hanya untuk menguji tahap berikutnya. Pakai keluaran
   terakhir atau fixture.
2. **Tidak ada penghapusan.** Retensi memindahkan ke `quarantine`, bisa
   dipulihkan byte per byte.
3. **Satu batch = satu unit arsip.** Satu album menjadi satu folder Drive. Foto
   tunggal tanpa parent menjadi batch `SINGLE_IMAGE` mandiri.
4. **Kode hanya sah sebagai balasan ke foto itu.** Notifikasi wajib mengutip
   fotonya; pengingat tanpa kutipan akan dijawab di ruang terbuka dan
   jawabannya diabaikan parser.
5. **Tenggat diukur dari `sourceAt` foto**, bukan dari saat bot memeriksa.
   Restart tidak boleh menunda penagihan.
6. **Pengiriman yang terputus tidak dikirim ulang otomatis.** Statusnya menjadi
   `RECONCILE_REQUIRED`, karena pesan yang mungkin sudah keluar tidak bisa
   ditarik kembali.
7. **Tidak ada timer produksi default.** Timer notifikasi hanya hidup bila
   fitur dinyalakan dan soket terpasang.
8. **Rahasia tidak pernah masuk repositori atau log.** Tidak dicetak, tidak
   dipotong sebagian, tidak ditempel ke pesan commit.

---

## 7. Cara membuktikan pekerjaan (wajib)

Setiap perbaikan harus dibuktikan **bisa gagal**. Urutannya:

1. Tulis tes yang menangkap perilaku salah → jalankan, harus **merah** dengan
   pesan yang tepat.
2. Perbaiki → jalankan ulang, harus **hijau**.
3. Kembalikan perilaku lama → harus **merah lagi**, dengan tes yang sama.
4. Pulihkan → hijau.

Tes yang lulus baik saat benar maupun saat rusak tidak membuktikan apa pun.
Exit code saja sering tidak cukup: sebuah bug pernah lolos karena validasi
berjalan setelah panggilan jaringan, dan exit code-nya tetap 2. Tes penggantinya
memeriksa **stderr**, bukan hanya exit code.

Kalau dua percobaan perbaikan gagal, diagnosisnya salah. Berhenti menambal dan
baca keadaan sebenarnya.

---

## 8. Batas pilot yang berlaku sekarang

| Batas | Nilai |
|---|---|
| Album antre | 10 |
| Foto per album | 10 |
| Ukuran per berkas | 10 MiB |
| Ukuran per album | 100 MiB |
| Tenggat per berkas | 30 detik |
| Percobaan ulang unduhan | 3 per foto |
| Konkurensi | serial |

Angka ini batas pilot, bukan kebijakan produksi. Kebijakan retensi, waktu tunggu
notifikasi, dan template nama belum final.

---

## 9. Perintah yang aman dan yang tidak

Selalu bisa dijalankan tanpa menyentuh jaringan:

```sh
node --no-warnings --test test/*.test.js          # suite Node
```

```sh
"C:/Users/agungtm/AppData/Local/hermes/hermes-agent/venv/Scripts/python.exe" -m unittest discover -s scripts -p 'test_*.py'
```

```sh
node scripts/local_pilot.mjs --help               # tidak menyentuh apa pun
```

Menyentuh Google, WhatsApp, atau database produksi — hanya setelah ACC:

```sh
node scripts/local_pilot.mjs --check-config
node scripts/local_pilot.mjs --start
node scripts/local_pilot.mjs --reconcile [--batch <id>]
node scripts/local_pilot.mjs --ack-success [--batch <id>]
node scripts/local_pilot.mjs --retention [--apply]
```

Mengirim pesan WhatsApp ke grup kantor adalah operasi eksternal yang tidak bisa
ditarik. Butuh ACC tertulis setiap kali.

---

## 10. Blocker yang sedang aktif: OAuth kedaluwarsa

Keadaan terverifikasi pada 26 November 2026:

| Fakta | Nilai |
|---|---|
| Token terakhir diperbarui | 17 Nov 2026 15:05 WITA |
| Batas 7 hari (status Testing) | 24 Nov 2026 |
| Gejala | `invalid_grant: Token has been expired or revoked` |
| Akibat | semua mode receiver berhenti `OFFICE_GET_FAILED` |

Penyebabnya bukan kode: project OAuth berstatus **External + Testing**, dan
Google membatasi refresh token tujuh hari untuk status itu. Masa berlaku
ditentukan status project di Google Cloud, **bukan** jumlah kredensial, bukan
alat yang dipakai (Node, n8n, atau lainnya).

Dua berkas yang sering disalahpahami:

| Berkas | Arti | Masa berlaku |
|---|---|---|
| `google_client_secret.json` | identitas aplikasi | tidak kedaluwarsa |
| `google_token.json` | izin pemilik akun | ikut status project |

Jalur yang tersedia, semuanya butuh tindakan manusia sekali:

| Jalur | Re-auth | Verifikasi Google | Catatan |
|---|---|---|---|
| External + Testing | tiap 7 hari | tidak | yang berjalan sekarang |
| External + Production | sekali | kemungkinan besar ya | scope `drive.file` dan `spreadsheets` tergolong sensitive |
| **Personal mode** | **tidak pernah** | tidak | hanya untuk akun pembuatnya; pilihan sekali dan **tidak bisa dibatalkan** |
| Service account | tidak pernah | tidak | berkas dimiliki identitas robot; folder dibagikan sekali |

Project kantor yang sudah ada **tidak bisa** diubah menjadi Personal. Personal
menuntut project baru, dibuat oleh akun yang akan memakainya.

**Planning tidak boleh mengusulkan cara melewati consent.** Tidak ada, dan
kalau ada itu cacat keamanan. Yang boleh diusulkan: jalur mana yang bebannya
paling ringan, dan apa yang harus diputuskan pemilik akun.

---

## 11. Jebakan yang sudah memakan korban

Kesalahan ini nyata, sudah terjadi di repositori ini. Jangan diulang.

**Git**

- `git checkout -- .` pernah menghapus seluruh pekerjaan belum-commit.
  Kembalikan berkas satu per satu dari `git show HEAD:<path>`.
- `core.autocrlf` **wajib `true`**. Blob disimpan LF, working tree CRLF.
  Mengubahnya ke `false` membuat diff meledak menjadi ratusan baris palsu.
- `git status` bisa melaporkan `M` padahal `git diff` kosong. Itu cache stat,
  bukan perubahan. Bandingkan hash: `git hash-object -- <file>` melawan
  `git rev-parse HEAD:<file>`.
- Line ending **campuran per berkas**, bukan per direktori: CRLF pada
  `scripts/local_pilot.mjs`, `scripts/drive_pilot.py`, `src/local-pilot.js`,
  `src/probe-runtime.js`, `test/pilot-correction.test.js`,
  `test/pilot-retention.test.js`; sisanya LF. Jangan menormalkan borongan.
  Periksa berkas yang akan disentuh sebelum menulis:

  ```sh
  node -e "const s=require('node:fs').readFileSync(process.argv[1],'utf8');console.log(s.includes('\r\n')?'CRLF':'LF')" <file>
  ```

**PowerShell di Windows**

- `Out-File -Encoding utf8` dan `Set-Content -Encoding UTF8` menambahkan BOM dan
  merusak tanda baca UTF-8. Tulis berkas lewat Node: `fs.writeFileSync(p, t, 'utf8')`.
- `node -e` dan `python -c` sebaris sering rusak dikutip PowerShell. Pakai
  berkas skrip.
- `start "" <url>` memotong URL pada `&`. Buka lewat Node dengan `execFileSync`.
- `/tmp` tidak bisa ditulis. Pakai `$LOCALAPPDATA/Temp`.

**Node**

- `node --test` memunculkan `ExperimentalWarning` SQLite yang membuat exit code
  bukan nol palsu. Pakai `--no-warnings` dan periksa baris `# pass` / `# fail`.

**Dokumentasi**

- Jangan mengubah teks kontrak di `documents/PRD.md` atau `documents/MVP.md`.
  Yang boleh diubah hanya pernyataan status. Acceptance criteria bukan tempat
  mencatat kemajuan.

---

## 12. Format keluaran untuk peran Planning

Rencana yang berguna di repositori ini punya bentuk ini:

1. **Keadaan sekarang** — apa yang benar-benar terbukti, dengan perintah atau
   berkas yang membuktikannya. Bukan ringkasan ingatan.
2. **Celah** — apa yang belum ada, dan dampaknya bila dibiarkan.
3. **Usulan** — kecil dan berurutan, satu perubahan bisa diuji sendiri.
4. **Cara membuktikan** — tes mana yang harus merah sebelum, dan hijau sesudah.
5. **Yang tidak dilakukan** — batas yang sengaja dihindari dan alasannya.
6. **Keputusan yang dibutuhkan manusia** — dipisahkan jelas dari pekerjaan kode.

Rencana disimpan di `.hermes/plans/`, laporan checkpoint di `.hermes/reports/`.
Keduanya di-ignore git; jangan jadikan bagian repositori.

Celah terbesar yang tersisa, berurutan: **retry tahap Drive**, **supervisor
proses + alert**, **retensi otomatis**. Ketiganya bisa dikerjakan tanpa token
Google yang hidup, jadi tidak terhalang blocker §10.

---

## 13. Sebelum commit

1. Suite Node dan Python hijau, dijalankan pada keadaan yang akan di-commit.
2. Angka di `README.md` cocok dengan pohon commit itu, bukan dengan pohon lain.
3. `git status --porcelain --untracked-files=all` diperiksa: tidak ada
   `test/.scratch/`, `data/`, `.hermes/`, atau berkas rahasia.
4. Pindai isi yang akan di-commit untuk pola rahasia (`GOCSPX-`, `ya29.`,
   `AIza`, `refresh_token`, `client_secret`, kunci privat).
5. Tunjukkan diff dan tunggu ACC. **Jangan pernah** push, membuat remote, atau
   mengubah visibilitas repositori atas inisiatif sendiri.
6. Pesan commit: satu kalimat imperatif, tanpa titik di akhir, lalu paragraf
   yang menjelaskan **mengapa**. Bahasa Indonesia. Tanpa jejak AI, tanpa
   `Co-Authored-By`.

---

## 14. Lingkungan

- Zona waktu pemilik proyek: **Asia/Makassar (WITA, UTC+8)**.
- n8n di VPS memakai UTC; setiap workflow terjadwal wajib disetel eksplisit.
- Mesin kerja ini hanya memiliki drive `C:`. Catatan lama menyebut
  `D:\Workflow Automation`; drive itu tidak ada di sini.
- Instance n8n dan VPS tidak dapat diperiksa dari repositori ini. Jangan
  mengarang keadaan di sana.
- OAuth aplikasi masih Testing, sehingga setiap uji Drive yang bergantung token
  bersifat sensitif waktu.
