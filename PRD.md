# PRD: Flight Ticket Sandbox (Website Tiket Pesawat untuk Latihan QA)

Versi 4. Dokumen ini adalah **sumber kebenaran**. Dokumen lain ([ARCHITECTURE.md](ARCHITECTURE.md), [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md), [API.md](API.md), [DATABASE.md](DATABASE.md), [LOCAL_DB.md](LOCAL_DB.md), [SECURITY.md](SECURITY.md), [AGENTS.md](AGENTS.md), [TODO.md](TODO.md), [README.md](README.md)) harus konsisten dengan dokumen ini, terutama bagian 14 (keputusan teknis) dan bagian 19 (keputusan hasil pemeriksaan silang).

Perubahan dari versi 3:
- Penerbangan **transit sampai 2 persinggahan** (kembali masuk cakupan).
- **Biaya platform** pada setiap transaksi.
- **Pilihan metode pembayaran** dengan biaya tambahan untuk metode selain Saldo Platform (pembayaran tetap satu tombol dan simulasi).
- **Race condition**: kebutuhan konkurensi yang wajib benar, dan bug race sengaja untuk latihan.
- Semua temuan pemeriksaan silang diselesaikan (bagian 19).

## 1. Ringkasan
Website penjualan tiket pesawat tiruan ke seluruh dunia, dipakai **hanya untuk latihan testing tim QA**. Tidak ada uang, tiket, atau data pelanggan asli.

Keputusan yang membentuk produk:
1. **Pembelian hanya lewat website.** Tidak ada aplikasi mobile, channel lain, atau API publik untuk pihak ketiga. API internal ada untuk UI dan latihan pengujian API.
2. **Pembayaran satu tombol "Bayar sekarang" langsung melunasi pesanan**, setelah pembeli memilih metode pembayaran. Tidak ada input kartu, 3DS, gateway, atau webhook. Metode selain Saldo Platform dikenai biaya tambahan.
3. **Semua data penerbangan adalah data mock** (seed deterministik). Tidak ada integrasi supplier.
4. **Satu instance per orang.** Tiap penguji menjalankan aplikasi dan database sendiri. Reset, chaos, dan bug hanya memengaruhi pemiliknya.

## 2. Tujuan
| Tujuan | Ukuran keberhasilan |
|---|---|
| Aplikasi realistis untuk berlatih menguji | QA dapat menjalankan alur cari, pesan, bayar, e-ticket, refund dari ujung ke ujung |
| Mudah diuji | Semua elemen interaktif punya `data-testid`, data bisa di-reset, seed deterministik |
| Mudah dijalankan | Satu PostgreSQL + satu aplikasi Next.js. Siap < 10 menit |
| Melatih mencari bug | Katalog bug sengaja (bagian 11) yang diaktifkan fasilitator, latihan dan penilaian di bagian 17 |
| Melatih menguji konkurensi | Skenario race condition (bagian 7.11) dan bug race sengaja |

Bukan tujuan: pendapatan, skala besar, kepatuhan legal (IATA, PCI, GDPR asli).

## 3. Persona
| Persona | Kebutuhan |
|---|---|
| **Pembeli (guest)** | Cari, pesan, bayar tanpa akun. Mengakses pesanan lewat PNR + email |
| **Pembeli (akun)** | Daftar, masuk, lihat riwayat, ajukan refund |
| **Admin** | Lihat semua pesanan, memproses refund, memakai alat QA |
| **Penguji** | Peserta latihan. Menjalankan instance sendiri, mencari bug, menulis laporan |
| **Fasilitator** | Menentukan bug aktif (variabel `BUGS`), memegang kunci jawaban, menilai laporan |

Penguji dan fasilitator memakai peran sistem yang sama (`user`/`admin`). Pemisahannya lewat cara bug diaktifkan (bagian 7.8), bukan lewat peran.

## 4. Ruang lingkup
**Termasuk:**
- Cari penerbangan: langsung dan **transit sampai 2 persinggahan**, one-way dan round-trip
- Filter dan sortir hasil (termasuk jumlah transit)
- Pesan: data penumpang, hold 15 menit, ringkasan harga lengkap (tarif, pajak, biaya layanan, biaya platform)
- Bayar: pilih metode, satu tombol, langsung lunas. Biaya tambahan untuk metode selain Saldo Platform
- E-ticket halaman web (dapat dicetak, watermark "TEST ONLY")
- Akses pesanan guest (PNR + email), akun, riwayat pesanan
- Batalkan pesanan `PENDING`, ajukan refund, admin menyetujui/menolak
- Multi-currency (kurs tetap) dan dua bahasa (ID, EN)
- Alat QA: reset, seed, chaos, majukan jam, bug sengaja lewat `BUGS`
- Penanganan konkurensi yang benar (7.11) dan bug race sengaja
- Materi pelatihan: tujuan belajar, latihan, templat laporan, penilaian

**Tidak termasuk:**
- Kartu sungguhan, 3DS, gateway, webhook, saldo nyata (Saldo Platform tanpa batas saldo)
- Redis, antrean job, worker, backend terpisah
- Email dan Mailpit (e-ticket tampil di web)
- Login Google, reset password, verifikasi email, kunci akun, klaim pesanan guest ke akun
- Penumpang tersimpan, markup rules, laporan penjualan
- Multi-city, kalender harga fleksibel, tiket terpisah antar maskapai dengan perlindungan konek
- Penerbangan transit yang terlewat (missed connection), perubahan jadwal oleh maskapai
- Enkripsi data paspor (data palsu, hanya dimasking di tampilan)
- Server bersama untuk banyak penguji
- Aplikasi mobile, hotel, asuransi, bagasi tambahan, kode promo, ubah jadwal, koreksi nama

## 5. Peta halaman

| Rute | Halaman | Akses |
|---|---|---|
| `/` | Beranda dengan form pencarian | publik |
| `/flights` | Hasil pencarian + filter + sortir | publik |
| `/booking/[id]` | Pesanan: data penumpang, ringkasan, pilihan metode, tombol Bayar | pemilik |
| `/booking/[id]/ticket` | E-ticket | pemilik |
| `/manage` | Akses pesanan dengan PNR + email | publik |
| `/login`, `/register` | Masuk, daftar | publik |
| `/account/bookings` | Riwayat pesanan | user |
| `/admin/bookings` | Daftar pesanan + filter | admin |
| `/admin/bookings/[id]` | Detail pesanan + keputusan refund | admin |
| `/admin/qa` | Panel alat QA | admin |
| `/help` | Bantuan singkat, akun uji | publik |
| `/404`, `/500` | Halaman kesalahan | publik |

URL tanpa prefix bahasa (bahasa disimpan di cookie `locale`). Header di semua halaman: banner **"Situs latihan, bukan tiket asli"**, pemilih bahasa (ID/EN), pemilih mata uang.

## 6. Alur utama

```
Beranda -> Cari -> Hasil -> Pilih itinerary (round-trip: pergi, lalu pulang)
   -> Ringkasan harga (quote) -> buat pesanan (PENDING, hold 15 mnt)
   -> Isi data penumpang dan kontak
   -> Pilih metode pembayaran (total berubah sesuai metode)
   -> Tombol "Bayar sekarang" -> TICKETED (lunas)
   -> E-ticket
```

Alur lain:
- **Hold habis** sebelum bayar: `EXPIRED`, kursi kembali.
- **Batalkan** pesanan `PENDING`: `CANCELLED`, kursi kembali.
- **Refund**: pembeli ajukan pada `TICKETED` -> `REFUND_REQUESTED`. Admin setuju -> `REFUNDED` (kursi kembali). Admin tolak -> `TICKETED`.

## 7. Kebutuhan fungsional

### 7.1 Pencarian (FR-S)
Istilah: **itinerary** = rangkaian 1 sampai 3 penerbangan langsung berurutan (0 sampai 2 transit) satu arah. **Penerbangan langsung (direct)** = satu baris `flights`.

| ID | Kebutuhan |
|---|---|
| FR-S1 | Autocomplete bandara (kode IATA, kota, nama), minimal 2 karakter, maks 10 hasil |
| FR-S2 | Form: asal, tujuan, tanggal pergi, tanggal pulang (opsional, untuk round-trip), penumpang (dewasa/anak/bayi), kelas kabin (`economy`, `premium`, `business`) |
| FR-S3 | Validasi: asal tidak sama dengan tujuan, tanggal pergi >= hari ini (tanggal lokal bandara asal, jam sistem), tanggal pulang >= tanggal pergi, **minimal 1 dewasa**, bayi <= dewasa, total penumpang termasuk bayi 1-9 |
| FR-S4 | Hasil menampilkan per itinerary: tiap segmen (maskapai, nomor penerbangan, asal, tujuan, jam berangkat/tiba di zona waktu bandara masing-masing), bandara dan lama transit, jumlah transit, durasi total, kelas, bagasi (nilai terkecil antar segmen), sisa kursi (terkecil antar segmen, tampil bila <= 5), **harga mulai dari** (tarif + pajak + biaya layanan untuk seluruh penumpang, belum termasuk biaya platform dan biaya metode bayar) |
| FR-S5 | Round-trip: pilih itinerary pergi dulu, baru daftar pulang tampil. Penerbangan pertama itinerary pulang harus berangkat **minimal 2 jam setelah** segmen terakhir itinerary pergi tiba (dibandingkan dalam UTC) |
| FR-S6 | Filter: jumlah transit maksimum (langsung, 1, 2), harga maksimum, maskapai (salah satu segmen), rentang jam berangkat pertama, bagasi termasuk |
| FR-S7 | Sortir: termurah, tercepat (durasi total), berangkat paling awal. Tie-break stabil: harga, lalu jam berangkat, lalu id segmen pertama |
| FR-S8 | Keadaan kosong: "Tidak ada penerbangan untuk pencarian ini" bila hasil 0 |
| FR-S9 | Itinerary yang salah satu segmennya kursinya kurang dari jumlah penumpang non-bayi tidak ditampilkan |
| FR-S10 | Tanggal di luar jendela seed: tampilkan "Jadwal tersedia dari `<tanggal awal>` sampai `<tanggal akhir>`". Rute tanpa jadwal: pesan kosong biasa |
| FR-S11 | Parameter pencarian tersimpan di URL (`/flights?from=...&to=...`) sehingga dapat dibagikan dan dimuat ulang |
| FR-S12 | **Aturan transit:** (a) hanya lewat bandara hub; (b) persinggahan di bandara yang sama, tidak pindah bandara; (c) lama transit **minimal 60 menit dan maksimal 480 menit** (UTC); (d) kabin sama di semua segmen; (e) bandara tidak boleh berulang dalam satu itinerary; (f) durasi total (berangkat pertama sampai tiba terakhir) maksimal 36 jam; (g) itinerary dihitung dari penerbangan langsung di seed saat pencarian, tidak disimpan |
| FR-S13 | Hasil dibatasi maksimal 100 itinerary setelah filter dan sortir. Itinerary langsung tidak disingkirkan oleh itinerary transit lain bila filter transit mengizinkan keduanya (sortir menentukan urutan) |

### 7.2 Harga, ringkasan, dan pesanan (FR-B)
| ID | Kebutuhan |
|---|---|
| FR-B1 | Memilih itinerary menampilkan ringkasan harga (quote), lalu membuat pesanan `PENDING` dan menahan kursi 15 menit (`hold_expires_at`) |
| FR-B2 | Harga dihitung di server dari id penerbangan yang dipilih (bukan dari angka kiriman klien). Klien mengirim `quoted_total` (total yang ditampilkan pada ringkasan). Jika total hasil hitung server berbeda: tolak dengan `PRICE_CHANGED` + total baru untuk disetujui |
| FR-B3 | Kursi dikurangi atomik **per segmen**. Satu segmen kurang: `SOLD_OUT` untuk seluruh pesanan |
| FR-B4 | Halaman pesanan menampilkan hitung mundur hold |
| FR-B5 | Form penumpang sebanyak yang dipesan, dengan validasi (bagian 8) |
| FR-B6 | Kontak: email dan telepon. Boleh kosong saat pesanan dibuat, **wajib** sebelum bayar |
| FR-B7 | Ringkasan harga menampilkan: tarif dasar, pajak, biaya layanan, **biaya platform**, pembulatan (jika ada), total, mata uang. Setelah metode dipilih: **biaya metode pembayaran** dan total bayar |
| FR-B8 | Guest mendapat PNR (6 karakter) dan akses lewat cookie bertanda tangan. User yang login: pesanan terikat ke akun |
| FR-B9 | Pembeli dapat membatalkan pesanan `PENDING` |
| FR-B10 | Hold habis: aksi apa pun pada pesanan `PENDING` menghasilkan `HOLD_EXPIRED` (410) dan pesanan menjadi `EXPIRED`. `GET` pesanan `EXPIRED` tetap 200 |
| FR-B11 | Pesanan memuat 1 sampai 6 segmen (round-trip dengan transit maksimum). **Semua segmen berhasil ditahan atau tidak ada yang tertahan** |
| FR-B12 | **Maksimal 3 pesanan `PENDING`** per pengguna (akun) atau per guest (`guest_id` di cookie). Lebih dari itu: `TOO_MANY_PENDING` |

### 7.3 Pembayaran satu tombol dan metode bayar (FR-P)
**Metode pembayaran (semua simulasi):**

| Kode | Nama | Biaya tambahan |
|---|---|---|
| `platform_balance` | Saldo Platform (metode utama) | tidak ada |
| `card` | Kartu | 2,9% dari total sebelum biaya metode |
| `bank_transfer` | Transfer bank | USD 1,00 tetap |
| `ewallet` | E-wallet | 1,5% dari total sebelum biaya metode |

| ID | Kebutuhan |
|---|---|
| FR-P1 | Halaman pesanan menampilkan pilihan metode (default `platform_balance`) dengan biaya tambahan masing-masing dan total bayar yang berubah sesuai pilihan, serta tombol **"Bayar sekarang"** dengan keterangan "Simulasi: pembayaran dianggap lunas" |
| FR-P2 | Tombol aktif hanya jika: status `PENDING`, hold belum habis, penumpang dan kontak lengkap dan valid, metode dipilih |
| FR-P3 | `POST /bookings/{id}/pay` dengan `method`. Dalam satu transaksi DB: kunci baris pesanan, buat baris `payments` (`paid`, `method`, `amount` total bayar, `surcharge_amount`), ubah pesanan ke `TICKETED`, buat nomor tiket per penumpang, catat riwayat status |
| FR-P4 | Tidak ada input kartu atau verifikasi tambahan. Tidak ada tahap "menunggu". Saldo Platform tidak punya batas saldo |
| FR-P5 | Tombol nonaktif setelah ditekan. Jika API dipanggil lagi untuk pesanan `TICKETED`: balas 200 dengan pembayaran yang sudah ada (abaikan `method` baru), tanpa pembayaran kedua |
| FR-P6 | **Total bayar** = total pesanan terkunci (termasuk biaya platform) + biaya metode (bagian 8) pada mata uang yang terkunci |
| FR-P7 | Sukses: arahkan ke e-ticket |
| FR-P8 | `GET /bookings/{id}/payment-options` mengembalikan daftar metode, biaya tambahan, dan total bayar tiap metode untuk pesanan itu |

### 7.4 E-ticket (FR-T)
| ID | Kebutuhan |
|---|---|
| FR-T1 | `/booking/[id]/ticket` hanya untuk `TICKETED` dan `REFUND_REQUESTED` |
| FR-T2 | Menampilkan PNR, nomor tiket per penumpang, nama, semua segmen (rute, jadwal, lama transit), kelas, bagasi, rincian harga dan total dibayar, metode bayar |
| FR-T3 | Watermark "TEST ONLY". Tata letak ramah cetak (CSS print) |
| FR-T4 | Paspor ditampilkan dimasking (4 digit terakhir) |
| FR-T5 | Penanda "Sudah terbang" bila segmen pertama sudah berangkat (dari jadwal dan jam sistem, bukan status) |

### 7.5 Akses pesanan dan akun (FR-A)
| ID | Kebutuhan |
|---|---|
| FR-A1 | `/manage`: input PNR + email. Cocok: pesanan ditampilkan dan browser mendapat **cookie akses** untuk pesanan itu, dengan hak sama seperti pemilik. Tidak cocok: pesan generik "Pesanan tidak ditemukan" |
| FR-A2 | Daftar: email unik (tidak peka huruf besar/kecil), password >= 8 karakter, nama. Masuk: email + password, sesi cookie `HttpOnly`. Email sudah terdaftar: `EMAIL_TAKEN` (409) |
| FR-A3 | `/account/bookings`: daftar pesanan user, filter status, paginasi |
| FR-A4 | Keluar menghapus cookie sesi |
| FR-A5 | Sesi berlaku 8 jam (diverifikasi dengan jam sistem, termasuk offset QA). Setelah itu 401 dan UI mengarahkan ke login lalu kembali ke halaman semula |
| FR-A6 | Pembatasan laju per IP: login 5/menit, pencarian 60/menit, `/bookings/lookup` 10/menit (`RATE_LIMITED`) |
| FR-A7 | Di luar cakupan: reset password, verifikasi email, kunci akun, klaim pesanan guest ke akun |
| FR-A8 | Pesanan milik orang lain (bukan pemilik) dijawab **404**, bukan 403, agar id tidak bocor |

### 7.6 Refund (FR-R)
| ID | Kebutuhan |
|---|---|
| FR-R1 | Pembeli mengajukan refund pada `TICKETED` dengan alasan teks (maks 500 karakter) |
| FR-R2 | Persentase dihitung saat pengajuan dan disimpan: **100%** jika lebih dari 24 jam sebelum keberangkatan segmen pertama, **50%** jika 24 jam atau kurang tetapi belum berangkat. **Setelah berangkat: ditolak** dengan `REFUND_NOT_ALLOWED` |
| FR-R3 | **Nominal refund** = total pesanan terkunci (termasuk biaya platform, **tidak** termasuk biaya metode pembayaran) x persentase, dibulatkan setengah ke atas di satuan terkecil. Biaya metode pembayaran **tidak dikembalikan** |
| FR-R4 | Status menjadi `REFUND_REQUESTED`. E-ticket tetap tampil dengan penanda |
| FR-R5 | Admin melihat daftar `REFUND_REQUESTED`, memilih **Setujui** atau **Tolak** (alasan wajib saat menolak). Admin tidak dapat mengubah nominal. Kelayakan tidak dihitung ulang saat persetujuan |
| FR-R6 | Setuju: `REFUNDED`, **seluruh kursi semua segmen kembali tepat sekali**, `payments.status` jadi `refunded`, nominal di `refund_amount`. Tolak: kembali `TICKETED`, nominal dan persentase refund dikosongkan, dan alasan penolakan disimpan di `refund_decision_reason` serta ditampilkan ke pembeli sampai ada pengajuan baru (riwayat status tetap mencatat) |
| FR-R7 | Setiap aksi admin tercatat di `audit_logs` |

### 7.7 Admin (FR-AD)
| ID | Kebutuhan |
|---|---|
| FR-AD1 | `/admin/bookings`: daftar semua pesanan, filter status, cari PNR/email, paginasi, urut terbaru |
| FR-AD2 | Detail: kontak, penumpang, segmen (dengan transit), pembayaran (metode, biaya tambahan), riwayat status, nominal refund |
| FR-AD3 | Hanya peran `admin`. Lainnya 403 (API) atau pengalihan (UI) |
| FR-AD4 | `/admin/qa`: panel alat QA (7.8) |

### 7.8 Alat QA (FR-Q)
Aktif hanya jika `QA_MODE=true`. Selain itu endpoint `/qa/*` menjawab 404 dan panel tidak tampil. Jika `QA_MODE=true` bersama `NODE_ENV=production`, aplikasi hanya mencetak peringatan di log.
| ID | Kebutuhan |
|---|---|
| FR-Q1 | **Reset**: hapus data transaksi (pesanan, segmen, penumpang, pembayaran, riwayat, audit log) dan pengguna non-seed, kembalikan akun seed ke kondisi awal, kembalikan `seats_left` = `seats_total`, setel offset jam ke 0, naikkan `session_epoch`. **Tidak** membangkitkan ulang data referensi dan **tidak** mengubah pengaturan chaos |
| FR-Q2 | **Seed**: hapus dan bangkitkan ulang data referensi (bandara, maskapai, penerbangan, kurs) dari `db/seed` dengan `SEED` dan `SEED_BASE_DATE` berlaku. Selalu menjalankan reset lebih dulu. Tanggal acuan disimpan di `qa_settings.seed_base_date` |
| FR-Q3 | **Chaos**: `latency_ms`, `error_rate` (0-1, HTTP 500 acak pada endpoint selain `/qa/*` dan auth), `price_drift_pct` (setelah itu satu kali `PRICE_CHANGED`, lalu harga baru diterima) |
| FR-Q4 | **Bug sengaja**: diaktifkan lewat variabel lingkungan `BUGS=id1,id2` saat aplikasi dijalankan oleh fasilitator. Panel QA dan `GET /qa/bugs` hanya menampilkan **jumlah** bug aktif. Perubahan `BUGS` butuh restart |
| FR-Q5 | **Majukan jam**: `POST /qa/time/advance {minutes}` (1-10080). Offset disimpan di database, hanya maju. Dipakai untuk hold, refund, sesi, harga dinamis, dan "sudah terbang". Kembali normal lewat reset |
| FR-Q6 | Pengaturan QA disimpan di tabel `qa_settings` dan berlaku untuk semua request |

### 7.9 Konten dan bahasa (FR-C)
| ID | Kebutuhan |
|---|---|
| FR-C1 | Dua bahasa: Indonesia (default) dan Inggris. Pilihan disimpan di cookie `locale` dan profil user |
| FR-C2 | Mata uang tampilan: IDR, USD, EUR, JPY, SGD, MYR, AUD, GBP. Kurs tetap dari seed |
| FR-C3 | Format tanggal, jam, angka sesuai bahasa. Jam penerbangan dalam zona waktu bandara |
| FR-C4 | `/help`: cara memakai situs latihan, daftar akun uji, penjelasan tombol Bayar, metode bayar, dan biaya |

### 7.10 Kondisi UI (FR-U)
| ID | Kebutuhan |
|---|---|
| FR-U1 | Halaman 404 dan 500 khusus, dengan tautan kembali ke beranda |
| FR-U2 | Skeleton loading untuk hasil pencarian, halaman pesanan, dan daftar |
| FR-U3 | Sesi habis (401): banner, arahkan ke login, kembali ke halaman semula setelah masuk |
| FR-U4 | Hold habis: halaman khusus dengan tombol "Cari lagi" (parameter pencarian terakhir terisi) |
| FR-U5 | Setelah bayar, tombol Back dari e-ticket tidak menampilkan form penumpang yang dapat diubah. Pesanan `TICKETED` selalu read-only |
| FR-U6 | Keadaan kosong dan pesan error dalam bahasa terpilih. Error validasi ditautkan ke field (aria) |
| FR-U7 | Dua tab dengan pesanan yang sama: aksi di tab kedua pada pesanan yang sudah berubah status menampilkan pesan `INVALID_STATE` yang jelas |
| FR-U8 | Itinerary transit menampilkan setiap segmen dan lama transit. Perubahan metode bayar memperbarui total bayar tanpa memuat ulang halaman |

### 7.11 Konkurensi (FR-X)
Perilaku di bawah wajib benar saat `BUGS` kosong, termasuk di bawah permintaan serentak. Tiap perilaku punya bug race sengaja (bagian 11) untuk latihan.

| ID | Skenario | Hasil yang benar |
|---|---|---|
| FR-X1 | Dua pesanan serentak untuk kursi terakhir sebuah segmen | Tepat satu berhasil, satu `SOLD_OUT`. `seats_left` tidak negatif dan tidak lebih dari `seats_total` |
| FR-X2 | Dua `POST /pay` serentak pada pesanan yang sama | Tepat satu baris `payments`. Kedua respons 200 dengan pembayaran yang sama |
| FR-X3 | `POST /pay` serentak dengan `POST /cancel` | Satu menang. Lawannya `INVALID_STATE`. Kursi konsisten dengan status akhir |
| FR-X4 | `POST /pay` serentak dengan hold habis (sapu) | Konsisten: bayar sebelum batas berhasil, sesudahnya `HOLD_EXPIRED`. Tidak ada status ganda |
| FR-X5 | Admin menyetujui dan menolak refund yang sama serentak, atau dua persetujuan serentak | Satu keputusan berlaku. Kursi kembali paling banyak sekali |
| FR-X6 | Empat pembuatan pesanan serentak oleh pengguna/guest yang sama | Maksimal 3 pesanan `PENDING` |
| FR-X7 | Sapu hold dan batal serentak pada pesanan yang sama | Kursi dikembalikan tepat sekali |
| FR-X8 | Dua pesanan multi-segmen serentak dengan segmen yang sama dalam urutan berlawanan | Tidak ada deadlock. Kunci diambil berurutan menurut id penerbangan |

Mekanisme wajib (rincian di SYSTEM_DESIGN): kunci baris pesanan (`SELECT ... FOR UPDATE`) untuk setiap perubahan status, `UPDATE` atomik bersyarat untuk kursi, kunci advisory per pengguna/guest untuk batas `PENDING`, pengambilan kunci berurutan.

## 8. Aturan validasi dan bisnis

### Penumpang
| Field | Aturan |
|---|---|
| Nama depan/belakang | 1-50 karakter, huruf latin, spasi, apostrof, tanda hubung. Tanpa angka |
| Tanggal lahir | Tidak di masa depan. Dewasa >= 12 th, anak 2-11 th, bayi < 2 th pada tanggal keberangkatan **segmen terakhir pesanan** |
| Kewarganegaraan | Kode negara 2 huruf |
| Paspor | Wajib jika rute internasional (negara bandara asal berbeda dari negara bandara tujuan akhir). Nomor 6-9 alfanumerik. Berlaku >= 6 bulan setelah tanggal tiba terakhir |
| Komposisi | Sama dengan pencarian. Minimal 1 dewasa. Bayi <= dewasa. Total <= 9. Dijaga di aplikasi (database tidak memakai CHECK untuk aturan ini) |

### Kontak
Email valid (maks 254). Telepon 8-15 digit, awalan `+` opsional.

### Harga
Dihitung di server dalam **USD sen (integer)**, satu fungsi dipakai bersama oleh quote, pembuatan pesanan, dan opsi pembayaran.

1. **Tarif per penumpang per segmen** = `base_price` segmen x faktor hari x faktor tipe, **dibulatkan setengah ke atas ke sen**.
   - Faktor hari (selisih tanggal keberangkatan segmen dan tanggal acuan harga): >= 60 hari 0,90; 30-59 hari 1,00; 14-29 hari 1,10; 7-13 hari 1,25; < 7 hari 1,50.
   - Faktor tipe: dewasa 1,00; anak 0,75; bayi 0,10.
   - Tanggal acuan harga: default **statis** = `qa_settings.seed_base_date`. Jika `DYNAMIC_PRICING=true`, tanggal acuan = jam sistem (termasuk offset QA).
2. **Subtotal tarif** = jumlah semua tarif semua penumpang semua segmen.
3. **Pajak** = round(10% x subtotal tarif), **sekali untuk seluruh pesanan** (bukan per segmen).
4. **Biaya layanan** = USD 3,00 (300 sen) per penumpang non-bayi **per segmen** (itinerary transit membayar lebih banyak).
5. **Biaya platform** = max(round(2,5% x (subtotal tarif + pajak + biaya layanan)), 200 sen). **Satu kali per transaksi (pesanan)**, tidak bergantung jumlah penumpang atau segmen.
6. **Total USD** `T0` = subtotal tarif + pajak + biaya layanan + biaya platform.
7. **Konversi**: `T0` x kurs mata uang pesanan, dibulatkan setengah ke atas ke satuan terkecil mata uang (IDR 0, JPY 0, lainnya 2 desimal). Ini `total_amount` pesanan, **terkunci** saat pesanan dibuat (kurs ikut terkunci).
8. **Biaya metode pembayaran** (dihitung saat bayar, dari `T0`): `platform_balance` 0; `card` round(2,9% x T0); `ewallet` round(1,5% x T0); `bank_transfer` 100 sen. Total bayar USD = `T0` + biaya metode. **Total bayar** = konversi total bayar USD x kurs terkunci, dibulatkan sekali. `surcharge_amount` = total bayar - `total_amount`.
9. **Tampilan baris**: tiap baris (tarif, pajak, biaya layanan, biaya platform, biaya metode) dikonversi dan dibulatkan sendiri. Total tetap acuan. Selisih ditampilkan sebagai baris **"Pembulatan"** bila tidak nol, sehingga jumlah baris selalu sama dengan total.
10. Harga mulai dari di hasil pencarian = (subtotal tarif + pajak + biaya layanan) untuk itinerary itu saja, dikonversi. Hanya informasi. Perbandingan `PRICE_CHANGED` memakai total ringkasan (`quoted_total`) yang dihitung fungsi harga yang sama.

### Kursi
- Ditahan: penumpang non-bayi (bayi tidak memakai kursi), pada **setiap segmen** pesanan.
- Dikembalikan saat `EXPIRED`, `CANCELLED`, `REFUNDED`, tepat sekali per segmen.

### Hold
15 menit dari pembuatan pesanan, selalu memakai jam sistem (termasuk offset QA), terlepas dari `DYNAMIC_PRICING`. **`hold_expires_at <= sekarang` berarti kedaluwarsa.**

### Refund
Lihat FR-R2 dan FR-R3.

## 9. Kebutuhan non-fungsional
- **Performa:** pencarian (termasuk itinerary transit) p95 < 1 dtk pada ~54.000 baris seed dengan indeks tepat. LCP < 2,5 dtk di lokal.
- **Keandalan data:** tidak ada oversell kursi. Pembayaran dan perubahan status dalam satu transaksi. Tidak ada deadlock pada pesanan multi-segmen.
- **Keamanan dasar:** lihat [SECURITY.md](SECURITY.md). argon2, JWT di cookie `HttpOnly` `SameSite=Lax`, validasi semua input, cek kepemilikan di setiap endpoint pesanan.
- **Aksesibilitas:** WCAG 2.1 AA dasar: label form, fokus terlihat, kontras, navigasi keyboard, error terbaca pembaca layar.
- **Responsif:** mobile-first, berfungsi dari lebar 360 px.
- **Dapat diuji:** `data-testid` stabil, seed deterministik, reset, jam dapat dimajukan.
- **Platform:** dua versi terbaru Chrome, Firefox, Edge, Safari. Node 20 LTS. Docker. Linux, macOS, Windows (WSL).
- **Log:** terstruktur dengan `request_id`. Tidak mencatat data pribadi selain email.
- **Dapat dijalankan sendiri:** `docker compose up -d` (PostgreSQL) lalu `npm run dev`. `npm run dev` menjalankan migrasi dan, bila database kosong, seed otomatis. `npm run db:migrate` dan `npm run db:seed` tetap tersedia untuk manual.

## 10. Akun dan data uji (hasil seed)
| Peran | Email | Password |
|---|---|---|
| User | `user@test.local` | `Test1234!` |
| Admin | `admin@test.local` | `Test1234!` |

**Data referensi** (generator ber-seed tetap `SEED=42`, tanggal acuan `SEED_BASE_DATE` **wajib diisi** format `YYYY-MM-DD`):
- ~300 bandara dan ~40 maskapai.
- **Hub:** ~28 bandara bertanda hub. **~150 pasangan rute** dua arah di `db/seed/routes.json` (daftar tetap), semuanya antar hub. Bandara non-hub tidak punya rute (hasil kosong, FR-S10). Transit hanya lewat hub, jadi pasangan hub yang tidak punya rute langsung tetap dapat dijangkau lewat 1 atau 2 transit.
- 1-3 penerbangan per hari per arah per rute, jendela **30 hari** (`SEED_BASE_DATE` sampai `SEED_BASE_DATE + 29`). Tiap penerbangan punya baris kabin `economy`, `premium`, `business`.
- Durasi = jarak lingkaran besar / 800 km/jam + 30 menit. Jam berangkat tersebar sepanjang hari (zona waktu bandara asal).
- Per kabin: economy `base_price` = 4000 + 8 x jarak_km sen USD, 150 kursi, bagasi 20 kg (sebagian maskapai 0); premium 1,6 x economy, 30 kursi, 30 kg; business 2,8 x economy, 20 kursi, 40 kg.
- Perkiraan ~54.000 baris penerbangan.
- 8 mata uang kurs tetap (USD 1; IDR 16000; EUR 0,92; JPY 150; SGD 1,35; MYR 4,70; AUD 1,50; GBP 0,79).
- Sumber detail: [DATABASE.md](DATABASE.md) bagian seed. Jika berbeda dari angka di atas, angka di PRD berlaku.

## 11. Katalog bug sengaja (untuk latihan)
Diaktifkan lewat `BUGS=<id,...>`. Mati secara default. Ditandai `INTENTIONAL-BUG: <id>` di kode. Kunci jawaban hanya di folder fasilitator (`facilitator/bugs.md`, tidak dibagikan ke penguji). Tingkat: 1 mudah, 2 sedang, 3 sulit. Total **18 bug**.

| ID | Bug | Area (FR) | Tingkat |
|---|---|---|---|
| `infant_gt_adult` | Validasi bayi <= dewasa dilewati. Pesanan tetap dapat dibuat dan dilanjutkan | Pencarian/pesanan (S3) | 1 |
| `return_before_depart` | Tanggal pulang sebelum pergi diterima dan aturan jeda 2 jam tidak diperiksa, sehingga daftar pulang menampilkan penerbangan sebelum tiba | Pencarian (S3, S5) | 1 |
| `sort_price_text` | Sortir harga sebagai teks ("1000" < "200") | Hasil (S7) | 2 |
| `tz_wrong` | Jam tiba ditampilkan dengan zona waktu asal | Tampilan (S4) | 2 |
| `jpy_rounding` | Pembulatan JPY salah (dipotong ke bawah, bukan dibulatkan) | Harga (bagian 8) | 2 |
| `seat_leak_cancel` | Kursi tidak kembali saat dibatalkan | Kursi (B9) | 2 |
| `double_pay` | Tidak ada kunci baris saat bayar: klik ganda atau panggilan serentak membuat dua baris `payments` | Pembayaran (P5, X2) | 2 |
| `layover_min_ignored` | Batas minimal transit 60 menit diabaikan | Transit (S12) | 2 |
| `transit_fee_once` | Biaya layanan hanya dikenakan sekali, bukan per segmen | Harga (B7, bagian 8) | 2 |
| `platform_fee_min_ignored` | Minimum biaya platform USD 2,00 tidak diterapkan | Harga (bagian 8) | 2 |
| `surcharge_wrong_method` | E-wallet dikenai tarif kartu (2,9%) | Metode bayar (P6) | 2 |
| `expired_payable` | Pesanan dengan hold habis masih bisa dibayar | Pembayaran (B10) | 3 |
| `refund_no_seat` | Refund disetujui tapi kursi tidak kembali | Refund (R6) | 3 |
| `refund_includes_surcharge` | Nominal refund memasukkan biaya metode pembayaran | Refund (R3) | 3 |
| `idor_booking` | Pesanan orang lain dapat dibuka lewat `id` | Keamanan (A8) | 3 |
| `race_oversell` | Pengurangan kursi baca-lalu-tulis (tidak atomik): pesanan serentak untuk kursi terakhir sama-sama berhasil | Konkurensi (X1) | 3 |
| `race_pending_limit` | Batas 3 `PENDING` diperiksa tanpa kunci: pesanan serentak melewati batas | Konkurensi (X6) | 3 |
| `race_seat_double_release` | Batal dan sapu hold serentak mengembalikan kursi dua kali | Konkurensi (X7) | 3 |

## 12. Metrik keberhasilan (sandbox)
- Semua alur utama dapat diuji otomatis (e2e) tanpa data manual.
- Reset selesai < 30 dtk. Seed ulang < 120 dtk.
- Setiap bug di katalog dapat dihidupkan, ditemukan lewat pengujian, dan dimatikan.
- Skenario QA terdokumentasi: fungsional, API, e2e UI, validasi, keamanan dasar, aksesibilitas, performa ringan, konkurensi.

## 13. Rencana fase
Rincian tugas di [TODO.md](TODO.md). **Fondasi selalu dikerjakan pertama.** Fase 1 sampai 8 diurutkan dari tersulit ke termudah.

| Fase | Isi | Sulit |
|---|---|---|
| Fondasi | Repo, Next.js, PostgreSQL, migrasi, seed (jaringan rute hub), auth dasar, util umum | 3 (dikerjakan pertama) |
| 1 | Harga lengkap (tarif, pajak, layanan, platform, metode), pesanan multi-segmen, hold, kursi atomik, penguncian (race), state machine, metode dan tombol Bayar | 5 |
| 2 | Pencarian dengan itinerary transit (hingga 2), round-trip, filter, sortir | 4 |
| 3 | Alat QA: reset (+ `session_epoch`), seed, chaos, majukan jam, mekanisme `BUGS` | 3 |
| 4 | Admin dan refund (100%/50%, biaya metode tidak dikembalikan) | 3 |
| 5 | Akun, akses guest (`/manage`), riwayat | 2 |
| 6 | E-ticket, halaman cetak, penanda sudah terbang | 2 |
| 7 | Konten, i18n, kondisi UI, aksesibilitas, `data-testid`, OpenAPI | 1 |
| 8 | Materi pelatihan: latihan, templat laporan, kunci jawaban fasilitator | 1 |

## 14. Keputusan teknis (kontrak antar dokumen)

### 14.1 Stack
- **Satu aplikasi Next.js (App Router) + TypeScript + Tailwind.** UI dan API (route handlers) satu proyek.
- **PostgreSQL 16** satu-satunya layanan eksternal. Tanpa Redis, worker, email.
- Driver `pg`, SQL migrasi biasa (`db/migrations/*.sql`), skrip seed (`db/seed`). Validasi Zod.
- Auth: email + password (argon2), sesi JWT di cookie `HttpOnly`, `SameSite=Lax`, masa berlaku 8 jam, diverifikasi dengan jam sistem aplikasi. Payload JWT memuat `session_epoch`.
- Akses guest: cookie bertanda tangan `booking_access` berisi id pesanan yang boleh diakses (maks 20, berlaku 7 hari). Cookie `guest_id` (uuid acak, **tidak** ditandatangani) untuk menghitung batas `PENDING`. Cookie `locale` untuk bahasa.
- Cookie dengan `session_epoch` lama: pada endpoint publik diperlakukan sebagai tidak ada (dan dihapus lewat respons). Pada endpoint yang butuh login: 401.
- `guest_id` (cookie biasa, tidak ditandatangani) **tidak** ikut aturan epoch: reset tidak membatalkannya. `POST /bookings` menerbitkannya bila belum ada (sebelum pesanan dibuat), jadi batas 3 `PENDING` dan FR-X6 berlaku sejak pesanan pertama.
- i18n: `next-intl` dengan `localePrefix: 'never'` (URL tanpa prefix). OpenAPI: berkas `openapi.yaml` di akar repo, dilayani di `/api/v1/openapi.json`.
- Jam: semua logika waktu memakai `clock.now()` di aplikasi (jam sistem + `time_offset_minutes`) yang dilewatkan sebagai parameter ke SQL. **Tidak ada** fungsi SQL `app_now()`.
- Konkurensi: kunci baris pesimistik (`SELECT ... FOR UPDATE`). **Tidak ada** kolom `version`. Kunci advisory lewat satu fungsi pembantu `lockKey(scope, id)` = `hashtextextended(scope || ':' || id, 0)`.
- Tes: Vitest (unit/integrasi), Playwright (e2e).
- Jalankan: `docker compose up -d` (PostgreSQL) lalu `npm run dev` (migrasi dan seed otomatis bila kosong). Database tes `flight_sandbox_test` dibuat lewat skrip init di compose.
- Tidak ada cache di memori proses selain pembatas laju.

### 14.2 Status pesanan
`PENDING`, `TICKETED`, `EXPIRED`, `CANCELLED`, `REFUND_REQUESTED`, `REFUNDED`.

```
PENDING --bayar--> TICKETED --ajukan refund--> REFUND_REQUESTED --setuju--> REFUNDED
   |                  ^                              |
   |--hold habis--> EXPIRED                          |--tolak--> TICKETED
   |--batal-------> CANCELLED
```
Status pembayaran (`payments.status`): `paid`, `refunded`. "Sudah terbang" bukan status, dihitung dari jadwal.

### 14.3 Tabel (12)
`users`, `airports`, `airlines`, `flights`, `bookings`, `booking_segments`, `passengers`, `payments`, `booking_status_history`, `fx_rates`, `audit_logs`, `qa_settings`.

Kolom khusus yang wajib ada:
- `users.is_seed`. `airports.is_hub`. `fx_rates.minor_units`. `flights`: kabin `economy`, `premium`, `business` (tanpa `first`).
- `bookings`: `adult_count`, `child_count`, `infant_count`, `price_breakdown` (jsonb, USD sen: `fare_subtotal`, `tax`, `service_fee`, `platform_fee`, `total_usd`), `total_amount`, `currency`, `fx_rate`, `guest_id` (nullable), `contact_email` dan `contact_phone` (nullable sampai bayar), `refund_reason`, `refund_requested_at`, `refund_decision_reason`. **Tanpa** `version`, **tanpa** `access_token_hash`, **tanpa** CHECK untuk aturan komposisi penumpang.
- `booking_segments`: `trip` (`outbound`/`return`), `position` (urutan di seluruh pesanan, 1-6), `seats`, snapshot penerbangan dan harga segmen.
- `passengers`: `ticket_number` (unik, dari sequence `ticket_number_seq`), `passport_last4`.
- `payments`: `method` (`platform_balance`, `card`, `bank_transfer`, `ewallet`), `amount` (total bayar), `surcharge_amount`, `status`, `refund_amount`, `refund_percent`. **Tanpa** `UNIQUE(booking_id)` (agar bug `double_pay` dapat dibuat). Jaminan satu pembayaran dipegang aplikasi lewat kunci baris dan cek status.
- `booking_status_history`: `actor_type` (`user`, `guest`, `admin`, `system`).
- `qa_settings` (satu baris): `latency_ms`, `error_rate`, `price_drift_pct`, `time_offset_minutes`, `session_epoch`, `seed_base_date`. Daftar bug aktif **tidak** di database.
- Tidak ada tabel: `saved_passengers`, `markup_rules`, `payment_events`.

### 14.4 Endpoint API (`/api/v1`)
| Method | Path | Akses |
|---|---|---|
| GET | `/airports?q=` | publik |
| POST | `/flights/search` | publik |
| POST | `/flights/quote` | publik |
| POST | `/bookings` | publik/user |
| GET | `/bookings/{id}` | pemilik |
| PUT | `/bookings/{id}/passengers` | pemilik |
| GET | `/bookings/{id}/payment-options` | pemilik |
| POST | `/bookings/{id}/pay` | pemilik |
| POST | `/bookings/{id}/cancel` | pemilik |
| POST | `/bookings/{id}/refund-request` | pemilik |
| GET | `/bookings/{id}/ticket` | pemilik |
| POST | `/bookings/lookup` | publik (PNR + email, memberi cookie akses) |
| POST | `/auth/register`, `/auth/login`, `/auth/logout` | publik |
| GET/PATCH | `/me` | user |
| GET | `/me/bookings` | user |
| GET | `/admin/bookings`, `/admin/bookings/{id}` | admin |
| POST | `/admin/bookings/{id}/refund/approve`, `/refund/reject` | admin |
| POST | `/qa/reset`, `/qa/seed`, `/qa/time/advance` | admin + `QA_MODE` |
| GET/PUT | `/qa/chaos` | admin + `QA_MODE` |
| GET | `/qa/bugs` (hanya `{ "active_count": n }`) | admin + `QA_MODE` |
| GET | `/health` | publik |

Bentuk pencarian: satu arah per panggilan. Body memuat `from`, `to`, `date`, `passengers`, `cabin`, `currency`, `filters`, `sort`, dan untuk daftar pulang `leg: "return"` dengan `outbound_arrive_at` (UTC) atau `outbound_itinerary` untuk aturan jeda 2 jam. Respons memuat `schedule_from` dan `schedule_until`. Quote dan pembuatan pesanan menerima `itineraries` (daftar id penerbangan terurut per arah), bukan harga dari klien.

### 14.5 Variabel lingkungan
`DATABASE_URL`, `JWT_SECRET`, `QA_MODE`, `SEED`, `SEED_BASE_DATE` (wajib, `YYYY-MM-DD`), `DYNAMIC_PRICING` (default `false`), `BUGS` (default kosong), `NEXT_PUBLIC_APP_URL`.

Tes (Vitest) menimpa `DATABASE_URL` ke database `flight_sandbox_test` (nama database diganti, host dan kredensial tetap) dan memaksa `BUGS` kosong. Playwright memakai database pengembangan dari `.env`.

### 14.6 Konvensi
- Uang: integer satuan terkecil + kode mata uang. Waktu: `timestamptz` UTC.
- Error: `{ code, message, details, request_id }`.
- Kode error dan status HTTP:

| Kode | HTTP |
|---|---|
| `VALIDATION_FAILED` | 400 |
| `PASSENGERS_INCOMPLETE` | 400 |
| `UNAUTHENTICATED` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `PRICE_CHANGED` | 409 |
| `SOLD_OUT` | 409 |
| `INVALID_STATE` | 409 |
| `TOO_MANY_PENDING` | 409 |
| `REFUND_NOT_ALLOWED` | 409 |
| `EMAIL_TAKEN` | 409 |
| `HOLD_EXPIRED` | 410 |
| `RATE_LIMITED` | 429 |
| `INTERNAL_ERROR` | 500 |

- Pembatasan laju di memori proses (login 5/menit, pencarian 60/menit, lookup 10/menit per IP).
- Pelepasan hold kedaluwarsa dilakukan malas: di awal pencarian, pembuatan pesanan, dan saat pesanan diakses.
- `page_size` default 20, maksimum 100.
- Nama fungsi pembaca bug: `isBugActive(id)`. Klaim JWT: `session_epoch`.

## 15. Risiko dan asumsi
| Risiko | Mitigasi |
|---|---|
| Oversell kursi dan race lain | Update atomik, kunci baris, kunci advisory, tes konkurensi (FR-X) |
| Deadlock pesanan multi-segmen | Kunci berurutan menurut id penerbangan |
| Pencarian transit lambat | Transit hanya lewat hub, jendela waktu transit, batas 100 hasil, indeks tepat, tes performa |
| Hold tidak dilepas tanpa worker | Pelepasan malas (14.6) |
| Fitur QA bocor ke lingkungan lain | `QA_MODE` default mati, dicek saat start dan di tiap endpoint |
| Bug sengaja bocor ke penguji | `BUGS` lewat env, panel hanya menampilkan jumlah, kunci jawaban di folder fasilitator |
| Penguji membaca `.env` dan kode instance sendiri | Diketahui: pengamanan hanya mencegah bocor tidak sengaja. Latihan yang dinilai butuh paket tanpa komentar penanda dan tanpa `facilitator/` (pertanyaan terbuka) |
| Bug sengaja tertukar dengan bug nyata | Penanda `INTENTIONAL-BUG`. Bug di luar katalog dilaporkan sebagai temuan nyata |
| Pemakai mengira ini situs asli | Banner di semua halaman, watermark e-ticket |
| Sesi lama setelah reset | `session_epoch` |
| `guest_id` tidak bertanda tangan dapat dihapus untuk melewati batas `PENDING` | Diterima untuk sandbox |

Asumsi: tiap penguji menjalankan instance sendiri. Fasilitator tahu cara mengatur `BUGS`.

## 16. Pertanyaan terbuka
- Siapa fasilitator dan siapa yang menulis `facilitator/bugs.md` serta soal latihan?
- Apakah perlu paket distribusi (mis. Docker image) tanpa komentar penanda bug dan tanpa `facilitator/` untuk latihan formal?
- Bagaimana cara menguji konkurensi di kelas: skrip bawaan (mis. permintaan paralel) atau cukup alat sendiri (curl, k6)?

## 17. Pelatihan QA

### 17.1 Tujuan belajar
Setelah latihan, penguji mampu:
1. Menurunkan kasus uji dari kebutuhan (FR) dan kriteria penerimaan (bagian 18).
2. Menguji validasi: kelas ekuivalensi dan nilai batas (usia, jumlah penumpang, tanggal, paspor, lama transit).
3. Menguji keadaan dan transisi status (state machine pesanan).
4. Menguji perhitungan berlapis (tarif, pajak, biaya layanan per segmen, biaya platform, biaya metode, kurs, pembulatan, refund).
5. Menguji itinerary transit (batas lama transit, durasi total, aturan hub, round-trip).
6. Menguji konkurensi dan klik ganda (kursi terakhir, bayar dua kali, bayar vs batal, batas `PENDING`).
7. Menguji otorisasi dan akses (IDOR, peran admin, cookie akses).
8. Menguji API langsung (status code, format error, validasi) selain lewat UI.
9. Menguji aksesibilitas dasar, responsif, bahasa, dan zona waktu.
10. Menulis laporan bug yang jelas dan dapat direproduksi.

### 17.2 Rangkaian latihan
| # | Latihan | Fokus | Bug terkait |
|---|---|---|---|
| L1 | Uji form pencarian: validasi dan nilai batas | Validasi | `infant_gt_adult`, `return_before_depart` |
| L2 | Uji filter dan sortir hasil | Fungsional, data | `sort_price_text` |
| L3 | Uji tampilan jadwal lintas zona waktu | Tampilan | `tz_wrong` |
| L4 | Uji perhitungan harga dan ganti mata uang | Perhitungan | `jpy_rounding` |
| L5 | Uji pembatalan dan ketersediaan kursi | Status, data | `seat_leak_cancel` |
| L6 | Uji klik ganda tombol Bayar dan panggilan API ganda | Konkurensi | `double_pay` |
| L7 | Uji hold habis (majukan jam) lalu bayar | Waktu, status | `expired_payable` |
| L8 | Uji alur refund (setuju/tolak, 24 jam, setelah berangkat) | Status, perhitungan | `refund_no_seat` |
| L9 | Uji akses pesanan milik orang lain | Keamanan | `idor_booking` |
| L10 | Uji itinerary transit: lama transit, durasi, filter transit | Fungsional, batas | `layover_min_ignored` |
| L11 | Uji rincian biaya: biaya layanan per segmen dan biaya platform | Perhitungan | `transit_fee_once`, `platform_fee_min_ignored` |
| L12 | Uji metode pembayaran dan biaya tambahan, serta refund dengan biaya metode | Perhitungan | `surcharge_wrong_method`, `refund_includes_surcharge` |
| L13 | Uji konkurensi: kursi terakhir, batas `PENDING`, batal vs sapu hold | Konkurensi | `race_oversell`, `race_pending_limit`, `race_seat_double_release` |
| L14 | Uji campuran: semua bug aktif, bebas | Eksplorasi | semua |

Latihan tanpa bug (alur normal) dilakukan lebih dulu agar penguji mengenali perilaku benar sebelum bug diaktifkan.

### 17.3 Templat laporan bug
Judul, area/FR, langkah reproduksi (bernomor), hasil yang diharapkan, hasil aktual, lingkungan (browser, versi, `QA_MODE`), bukti (screenshot/log/respons API), tingkat keparahan (kritis/mayor/minor/kosmetik).

### 17.4 Penilaian
- **Temuan:** poin sesuai tingkat bug (tingkat 1 = 1 poin, 2 = 2 poin, 3 = 3 poin). Bug valid di luar katalog mendapat 2 poin.
- **Kualitas laporan:** 0-2 poin per laporan (0 tidak dapat direproduksi, 1 cukup, 2 jelas dan lengkap).
- **Cakupan:** daftar skenario yang dicoba (bonus).
- Laporan ganda untuk bug yang sama dihitung sekali.

### 17.5 Materi fasilitator
Folder `facilitator/` (tidak dibagikan ke penguji): `bugs.md` (kunci jawaban, langkah memicu, lokasi kode, catatan bahwa `expired_payable` hanya terpicu lewat API setelah jam dimajukan karena halaman pesanan menyapu hold), `rubrik.md`, `skenario-lanjutan.md`. Sudah dibuat. Panduan penguji (L1-L14 dan templat laporan tanpa ID bug) ada di `docs/latihan.md`.

## 18. Kriteria penerimaan (alur inti)
Format: Diberikan / Ketika / Maka.

**AC-1 Pencarian dasar.** Diberikan seed default dan rute langsung CGK-SIN pada tanggal dalam jendela. Ketika pengguna mencari 1 dewasa kelas economy. Maka hasil menampilkan minimal satu itinerary langsung dengan harga mulai dari, jam dalam zona waktu bandara, dan tombol pilih.

**AC-2 Validasi pencarian.** Diberikan form pencarian. Ketika bayi lebih banyak dari dewasa, atau tidak ada dewasa, atau total > 9, atau asal = tujuan. Maka pencarian ditolak dengan pesan pada field terkait dan tidak ada request pencarian terkirim.

**AC-3 Membuat pesanan.** Diberikan itinerary dengan kursi cukup. Ketika pengguna memilihnya. Maka pesanan `PENDING` dibuat, hold 15 menit berjalan, `seats_left` setiap segmen berkurang sebanyak penumpang non-bayi.

**AC-4 Kursi habis.** Diberikan sisa kursi salah satu segmen kurang dari jumlah penumpang. Ketika pesanan dibuat. Maka `SOLD_OUT`, tidak ada pesanan terbentuk, kursi semua segmen tidak berubah.

**AC-5 Bayar satu tombol.** Diberikan pesanan `PENDING` dengan penumpang dan kontak lengkap, hold aktif, metode `platform_balance`. Ketika "Bayar sekarang" ditekan. Maka status `TICKETED`, tepat satu baris `payments` `paid` dengan `surcharge_amount` 0, nomor tiket terbentuk, pengguna melihat e-ticket.

**AC-6 Bayar dua kali.** Diberikan pesanan `TICKETED`. Ketika `POST /pay` dipanggil lagi (metode apa pun). Maka respons 200 dengan pembayaran yang sama dan tetap satu baris `payments`.

**AC-7 Tombol nonaktif.** Diberikan data penumpang/kontak belum lengkap atau hold habis. Ketika halaman pesanan dibuka. Maka tombol Bayar nonaktif, dan API menolak dengan `PASSENGERS_INCOMPLETE` atau `HOLD_EXPIRED`.

**AC-8 Hold habis.** Diberikan pesanan `PENDING`. Ketika jam dimajukan 16 menit lalu pesanan diakses. Maka status `EXPIRED`, kursi semua segmen kembali, halaman hold habis tampil.

**AC-9 Batas pesanan.** Diberikan pengguna punya 3 pesanan `PENDING`. Ketika membuat pesanan keempat. Maka `TOO_MANY_PENDING`.

**AC-10 Refund 100% dan 50%.** Diberikan pesanan `TICKETED`. Ketika refund diajukan > 24 jam sebelum berangkat. Maka persentase 100%. Ketika diajukan <= 24 jam. Maka 50%. Ketika setelah berangkat. Maka `REFUND_NOT_ALLOWED`.

**AC-11 Keputusan refund.** Diberikan `REFUND_REQUESTED`. Ketika admin setuju. Maka `REFUNDED`, kursi semua segmen kembali sekali, payment `refunded` dengan nominal tersimpan. Ketika admin tolak dengan alasan. Maka `TICKETED` lagi, nominal dan persentase refund kosong, dan pembeli melihat alasan penolakan.

**AC-12 Otorisasi.** Diberikan pesanan milik pengguna A. Ketika pengguna B atau tanpa cookie akses meminta `/bookings/{id}`. Maka 404 tanpa membocorkan data. Diberikan non-admin. Ketika memanggil `/admin/*`. Maka 403.

**AC-13 Akses guest.** Diberikan pesanan guest. Ketika PNR + email benar dimasukkan di `/manage`. Maka pesanan tampil dan cookie akses diberikan. Ketika salah salah satu. Maka pesan generik "Pesanan tidak ditemukan".

**AC-14 Reset dan seed.** Diberikan `QA_MODE=true` dan ada data transaksi. Ketika `/qa/reset` dipanggil admin. Maka data transaksi dan user non-seed hilang, kursi kembali ke total, offset jam 0, chaos tidak berubah, sesi lama menghasilkan 401. Ketika `/qa/seed` dipanggil. Maka data referensi dibangkitkan ulang dari `SEED` dan `SEED_BASE_DATE` dan reset dijalankan lebih dulu. Ketika `QA_MODE=false`. Maka `/qa/*` menjawab 404.

**AC-15 Harga konsisten.** Diberikan `DYNAMIC_PRICING=false`. Ketika pencarian yang sama dijalankan pada hari berbeda (jam dimajukan). Maka harga sama. Jumlah semua baris ringkasan sama dengan total.

**AC-16 Itinerary transit.** Diberikan dua hub tanpa rute langsung yang terhubung lewat satu hub. Ketika dicari. Maka hasil memuat itinerary 1 transit dengan lama transit 60-480 menit dan durasi total <= 36 jam. Itinerary dengan transit < 60 atau > 480 menit tidak muncul. Filter "langsung saja" menyembunyikan itinerary transit.

**AC-17 Harga transit.** Diberikan itinerary 1 transit (2 segmen) untuk 2 dewasa. Ketika quote dihitung. Maka biaya layanan = 2 penumpang x 2 segmen x USD 3,00, pajak dihitung sekali dari subtotal gabungan, biaya platform sekali.

**AC-18 Biaya platform.** Diberikan total (tarif + pajak + layanan) USD 40,00. Maka biaya platform = USD 2,00 (minimum, karena 2,5% = USD 1,00). Diberikan total USD 200,00. Maka biaya platform = USD 5,00.

**AC-19 Metode pembayaran.** Diberikan pesanan dengan `T0` USD 200,00. Ketika memilih `card`. Maka biaya metode USD 5,80 dan total bayar USD 205,80. `ewallet`: USD 3,00. `bank_transfer`: USD 1,00. `platform_balance`: USD 0. Payment tersimpan dengan `method` dan `surcharge_amount` sesuai.

**AC-20 Refund dan biaya metode.** Diberikan pesanan dibayar dengan `card` dan refund 100% disetujui. Maka nominal refund = total pesanan terkunci (termasuk biaya platform) dan biaya metode tidak dikembalikan.

**AC-21 Konkurensi kursi.** Diberikan satu segmen dengan 1 kursi tersisa. Ketika dua pesanan dibuat serentak. Maka tepat satu berhasil dan satu `SOLD_OUT`. `seats_left` tidak pernah negatif.

**AC-22 Konkurensi bayar.** Diberikan pesanan `PENDING`. Ketika `POST /pay` dipanggil dua kali serentak. Maka tepat satu baris `payments` dan kedua respons 200 dengan pembayaran yang sama.

**AC-23 Konkurensi bayar vs batal.** Diberikan pesanan `PENDING`. Ketika `POST /pay` dan `POST /cancel` dipanggil serentak. Maka satu berhasil, lawannya `INVALID_STATE`, dan kursi konsisten dengan status akhir.

**AC-24 Konkurensi batas PENDING dan refund.** Diberikan pengguna tanpa pesanan `PENDING`. Ketika empat pesanan dibuat serentak. Maka paling banyak 3 `PENDING`. Ketika dua keputusan refund yang sama diproses serentak. Maka satu berlaku dan kursi kembali sekali.

## 19. Keputusan hasil pemeriksaan silang
Ringkasan penyelesaian 30 temuan. Dokumen turunan harus mengikuti tabel ini.

| # | Temuan | Keputusan |
|---|---|---|
| 1 | Pajak round-trip per penerbangan vs gabungan | Pajak dihitung **sekali** untuk seluruh pesanan (bagian 8). Tarif dibulatkan ke sen per penumpang per segmen. Klien tidak mengirim harga per penerbangan. Fungsi harga tunggal dipakai bersama |
| 2 | `quoted_total_usd_cents` vs `accepted_price` | Klien mengirim `quoted_total` (total ringkasan, mata uang pesanan) bersama `itineraries`. Server membandingkan dengan hasil hitung (FR-B2). Bentuk lain dihapus |
| 3 | `SEED_BASE_DATE` kosong | Wajib diisi. Disimpan di `qa_settings.seed_base_date` |
| 4 | Cookie epoch lama di endpoint publik | Diperlakukan sebagai tidak ada dan dihapus (14.1). Endpoint yang butuh login: 401 |
| 5 | Parameter seed berbeda | Angka di bagian 10 berlaku |
| 6 | Batas hold `<` vs `<=` | `hold_expires_at <= sekarang` = kedaluwarsa |
| 7 | `EXPIRED` dijawab `HOLD_EXPIRED` atau `INVALID_STATE` | Aksi pengubah: `HOLD_EXPIRED` (410). `GET`: 200 |
| 8 | Kolom `version` | Dihapus. Kunci baris pesimistik |
| 9 | `app_now()` vs `clock.now()` | `clock.now()` di aplikasi. Tanpa `app_now()` |
| 10 | Reset dan chaos | Reset tidak mengubah chaos (FR-Q1) |
| 11 | `QA_MODE` di produksi | Peringatan log saja |
| 12 | SQL tanpa `actor_type` | `actor_type` selalu diisi |
| 13 | CHECK komposisi penumpang | Dilepas dari database. Validasi di aplikasi |
| 14 | `return_before_depart` tak teramati | Efek bug didefinisikan di bagian 11 |
| 15 | Prefix `[locale]` | `localePrefix: 'never'` |
| 16 | Kedaluwarsa sesi dan jam QA | Verifikasi `exp` memakai `clock.now()` |
| 17 | Perintah menjalankan | `npm run dev` menjalankan migrasi dan seed otomatis bila kosong (kosong = belum ada baris `flights`; tanggal acuan = hari itu) |
| 18 | Arti "seed" pada reset | Reset tidak membangkitkan ulang data referensi. `/qa/seed` yang melakukannya (didahului reset) |
| 19 | `guest_id` ditandatangani atau tidak | Tidak ditandatangani |
| 20 | Penanda akun seed | `users.is_seed` |
| 21 | Nama kolom komposisi | `adult_count`, `child_count`, `infant_count` |
| 22 | Nomor tiket | Sequence `ticket_number_seq` |
| 23 | Cache memori | Tidak ada. Pembatas laju satu-satunya. `schedule_from/until` dihitung dari `qa_settings.seed_base_date` dan +29 hari |
| 24 | Contoh API tidak konsisten | Dikoreksi. Jendela = 30 tanggal (`SEED_BASE_DATE` sampai +29) |
| 25 | 403 vs 404 | Pesanan milik orang lain: 404 (FR-A8) |
| 26 | Penamaan | `isBugActive(id)`, `session_epoch`, `openapi.yaml` dilayani di `/api/v1/openapi.json` |
| 27 | Kasus kecil API | `EMAIL_TAKEN` (409). `page_size` maks 100. Menit majukan jam 1-10080. Nominal dan persentase refund dikosongkan saat ditolak, alasan tolak disimpan di `refund_decision_reason` dan tampil ke pembeli |
| 28 | Batas laju tanpa dasar | Ditetapkan di FR-A6 |
| 29 | Kunci advisory | Satu fungsi `lockKey(scope, id)` (14.1) |
| 30 | Hal kecil | DB tes dibuat oleh skrip init compose. Tidak ada bug SQL injection dan kueri selalu berparameter. Urutan fase dibuat monoton (bagian 13). Cookie `locale` terdaftar |
