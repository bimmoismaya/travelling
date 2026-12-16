# SECURITY.md

Kebijakan keamanan Flight Ticket Sandbox, situs tiket pesawat tiruan untuk latihan QA. Acuan kebutuhan: [PRD.md](PRD.md) (versi 4). Jika dokumen ini bertentangan dengan PRD, PRD yang menang.

## 1. Sifat proyek
Situs ini hanya untuk latihan testing. Tidak ada uang, tiket, atau data pelanggan asli. Pembayaran hanyalah satu tombol yang melunasi pesanan, setelah pembeli memilih metode (Saldo Platform, kartu, transfer bank, atau e-wallet) yang semuanya simulasi. Kita tetap menerapkan praktik keamanan dasar agar latihan realistis, dan agar situs tidak disalahgunakan atau disalahpahami sebagai layanan nyata.

## 2. Model penerapan
- **Satu instance per orang**, dijalankan di komputer lokal masing-masing (PostgreSQL di Docker + aplikasi Next.js). Tidak ada server bersama di MVP.
- Database hanya di-bind ke `127.0.0.1`. Aplikasi dijalankan di `localhost`.
- Jika suatu saat ada deployment yang dapat diakses jaringan, itu di luar MVP dan wajib: akses terbatas (VPN atau basic auth), HTTPS, `QA_MODE=false`, serta banner "Situs latihan, bukan tiket asli".
- Banner "Situs latihan, bukan tiket asli" tampil di semua halaman. E-ticket berwatermark "TEST ONLY".
- `QA_MODE=true` bersama `NODE_ENV=production` hanya menghasilkan peringatan di log, bukan penolakan start. Karena itu pengendalian utamanya adalah disiplin penerapan: jangan menjalankan instance yang dapat diakses jaringan dengan `QA_MODE=true`.

## 3. Lingkup pengujian untuk penguji
**Boleh diuji** pada instance milik sendiri:
- Semua fitur di PRD: pencarian (langsung dan transit), pesanan, pilihan metode bayar dan tombol Bayar, e-ticket, refund, akun, akses guest, admin, API internal.
- Uji keamanan dasar: validasi input, XSS, SQL injection pada input yang tampak, otorisasi (IDOR, akses admin oleh non-admin, cookie akses guest), manajemen sesi (kedaluwarsa 8 jam, sesi setelah reset), pembatasan laju (login 5/menit, pencarian 60/menit, lookup 10/menit per IP).
- Uji konkurensi (FR-X): permintaan paralel untuk kursi terakhir, pembayaran ganda, bayar vs batal, batas `PENDING`, keputusan refund ganda. Gunakan jumlah permintaan paralel yang wajar (puluhan, bukan ribuan) agar mesin sendiri tidak terganggu.
- Alat QA bila `QA_MODE=true`: reset, seed, chaos, majukan jam.

**Dilarang:**
- Menyerang sistem di luar instance sendiri (jaringan kantor, internet, layanan pihak ketiga, instance milik orang lain).
- Uji beban atau DoS yang mengganggu mesin atau jaringan bersama.
- Memasukkan data pribadi, kredensial, atau dokumen asli. Gunakan data palsu.
- Menggunakan temuan atau teknik dari latihan ini terhadap sistem nyata.

## 4. Bug sengaja dan temuan nyata
- **Bug sengaja** adalah katalog 18 bug di PRD bagian 11 (`infant_gt_adult`, `return_before_depart`, `sort_price_text`, `tz_wrong`, `jpy_rounding`, `seat_leak_cancel`, `double_pay`, `layover_min_ignored`, `transit_fee_once`, `platform_fee_min_ignored`, `surcharge_wrong_method`, `expired_payable`, `refund_no_seat`, `refund_includes_surcharge`, `idor_booking`, `race_oversell`, `race_pending_limit`, `race_seat_double_release`). Mati secara default dan diaktifkan fasilitator lewat variabel lingkungan `BUGS` (daftar ID dipisah koma). Perubahan butuh restart.
- **Penguji tidak melihat daftar bug lewat aplikasi.** Panel `/admin/qa` dan `GET /qa/bugs` hanya menampilkan jumlah bug aktif (`active_count`). Nama, ID, dan petunjuk tidak boleh muncul di UI, respons API, pesan error, header, atau log aplikasi.
- **Batas pengamanan ini diketahui:** penguji menjalankan instance sendiri, jadi penguji yang membuka `.env` atau membaca kode (termasuk komentar `INTENTIONAL-BUG: <id>`) dapat mengetahui bug aktif. Mekanisme ini hanya mencegah bocor tidak sengaja lewat UI, API, dan log. Untuk latihan yang dinilai diperlukan paket distribusi tanpa komentar penanda dan tanpa folder `facilitator/` (pertanyaan terbuka PRD bagian 16).
- Kode bug ditandai `INTENTIONAL-BUG: <id>`. Kunci jawaban hanya di folder fasilitator (`facilitator/bugs.md`) yang tidak dibagikan ke penguji.
- **Temuan di luar katalog** (kerentanan atau bug yang tidak sengaja) diperlakukan sebagai temuan nyata: dilaporkan dan diperbaiki, dan mendapat penilaian sesuai PRD bagian 17.4.
- Bug sengaja boleh dieksploitasi untuk latihan. Jangan menyebarkan kunci jawaban ke penguji lain.
- Bug sengaja tertentu sengaja menghapus pengaman: `idor_booking` melewati pemeriksaan kepemilikan, dan `double_pay`, `race_oversell`, `race_pending_limit`, `race_seat_double_release` menghapus kunci atau keatomikan. Di luar bug-bug itu, pengaman wajib selalu aktif.
- **Tidak ada bug SQL injection di katalog.** Semua kueri selalu berparameter. Jika penguji menemukan SQL injection, itu temuan nyata.

## 5. Melaporkan temuan
- Buat issue di repo dengan label `security` untuk temuan umum. Untuk temuan nyata yang rinci eksploitnya, kirim langsung ke pemilik proyek terlebih dahulu.
- Gunakan templat laporan di PRD bagian 17.3: judul, area/FR, langkah reproduksi bernomor, hasil diharapkan, hasil aktual, lingkungan (browser, versi, status `QA_MODE`), bukti, tingkat keparahan.
- Jangan menyertakan nilai `BUGS` atau menebak ID bug dalam laporan publik sebelum penilaian selesai.
- Alamat kontak pemilik proyek belum ditetapkan. Isi saat repo dipublikasikan.

## 6. Aturan untuk pengembang

**Rahasia dan konfigurasi**
- Jangan commit rahasia. Pakai `.env`, sertakan `.env.example` tanpa nilai rahasia.
- Variabel yang dipakai: `DATABASE_URL`, `JWT_SECRET`, `QA_MODE`, `SEED`, `SEED_BASE_DATE` (wajib), `DYNAMIC_PRICING`, `BUGS`, `NEXT_PUBLIC_APP_URL`.
- `QA_MODE` default mati. Dicek saat aplikasi mulai dan di setiap endpoint `/qa/*`. Bila mati, endpoint menjawab 404.

**Autentikasi dan sesi**
- Password di-hash dengan argon2. Akun uji (`user@test.local`, `admin@test.local`, password `Test1234!`) hanya ada dari seed lokal (`users.is_seed`).
- Sesi berupa JWT di cookie `HttpOnly`, `SameSite=Lax`, berlaku 8 jam, memuat `session_epoch`. Kedaluwarsa (`exp`) diverifikasi dengan `clock.now()` (jam sistem + offset QA), bukan jam nyata pustaka, supaya "majukan jam" dapat menguji sesi habis.
- Setelah `/qa/reset`, `session_epoch` naik. Cookie sesi dan `booking_access` dengan epoch lama: pada endpoint publik diperlakukan sebagai tidak ada (dan dihapus lewat respons), pada endpoint yang butuh login ditolak dengan 401.
- Akses guest memakai dua cookie. `booking_access` ditandatangani dengan `JWT_SECRET`, memuat id pesanan yang boleh diakses (maksimal 20) dan `session_epoch`, berlaku 7 hari, `HttpOnly`, `SameSite=Lax`. `guest_id` adalah uuid acak yang **tidak ditandatangani** dan hanya dipakai menghitung batas 3 pesanan `PENDING` (tidak memberi akses ke data). Karena tidak ditandatangani, guest dapat menghapusnya untuk melewati batas `PENDING`. Ini diterima untuk sandbox dan boleh dilaporkan sebagai catatan, bukan bug.
- Pencarian pesanan guest (`/manage`, `POST /bookings/lookup`) mengembalikan pesan generik "Pesanan tidak ditemukan" untuk PNR atau email yang salah. Jangan membedakan penyebabnya.
- Pembatasan laju di memori proses (login 5/menit, pencarian 60/menit, lookup 10/menit per IP, `RATE_LIMITED`). Ini satu-satunya state di memori proses.
- Daftar email: email yang sudah terdaftar dijawab `EMAIL_TAKEN` (409). Ini sengaja membuka keberadaan email, dapat diterima karena data palsu.

**Otorisasi**
- Setiap endpoint pesanan memeriksa kepemilikan: user pemilik (`user_id` cocok), atau id pesanan ada di cookie `booking_access` untuk guest. **Pesanan milik orang lain dijawab 404, bukan 403**, agar keberadaan id tidak bocor (FR-A8).
- Endpoint `/admin/*` memeriksa peran `admin` (403 bila bukan).
- Bug `idor_booking` adalah satu-satunya tempat pemeriksaan kepemilikan boleh dilewati, dan hanya saat `BUGS` memuatnya.

**Data**
- Data paspor, kontak, dan penumpang adalah data palsu. **Tidak dienkripsi** di database (keputusan PRD bagian 4), tetapi **dimasking di semua tampilan dan respons API** (hanya 4 digit terakhir paspor).
- Jangan menaruh data pribadi nyata di seed, tes, atau contoh.
- **Kueri selalu berparameter** (tidak ada penyambungan string). Tidak ada pengecualian, karena tidak ada bug SQL injection di katalog.
- Validasi semua input di batas sistem dengan Zod. Pesan error konsisten (`{ code, message, details, request_id }`) dan tidak membocorkan detail internal.
- Log terstruktur dengan `request_id`, tidak mencatat data pribadi selain email, tidak mencatat password, token, isi `BUGS`, atau ID bug.

**Harga dan pembayaran**
- Harga dihitung di server dari id penerbangan yang dipilih, tidak dari angka kiriman klien. Klien hanya mengirim `quoted_total` untuk dibandingkan (`PRICE_CHANGED` bila beda).
- Metode pembayaran divalidasi terhadap daftar tetap (`platform_balance`, `card`, `bank_transfer`, `ewallet`). Metode lain: `VALIDATION_FAILED`. Tidak ada data kartu yang diterima atau disimpan.

**Konkurensi**
- Perubahan status pesanan memakai kunci baris pesimistik (`SELECT ... FOR UPDATE`), pengurangan kursi memakai `UPDATE` atomik bersyarat, batas `PENDING` memakai kunci advisory (`lockKey`), dan kunci multi-segmen diambil berurutan menurut id penerbangan. Pengaman ini hanya boleh dihapus oleh bug race sengaja yang terkait.

**Lainnya**
- Perubahan skema lewat migrasi SQL berurutan.
- Perbarui dependensi berkala dan jalankan `npm audit`.
- Header dasar: `X-Content-Type-Options`, `Referrer-Policy`, dan kebijakan CSP yang wajar.

## 7. Alat QA dan risikonya
| Alat | Risiko | Kendali |
|---|---|---|
| `/qa/reset` | Menghapus data transaksi dan pengguna non-seed, membuat sesi lama tidak valid | Admin dan `QA_MODE=true`. Hanya pada instance lokal. Tidak membangkitkan ulang data referensi dan tidak mengubah chaos |
| `/qa/seed` | Menghapus dan membangkitkan ulang data referensi (selalu didahului reset) | Admin dan `QA_MODE=true`. Membutuhkan `SEED_BASE_DATE` valid |
| `/qa/chaos` | Menghasilkan error 500 acak, latensi, dan harga berubah | Hanya `QA_MODE`. Tidak berlaku untuk endpoint `/qa/*` dan auth. Tidak direset oleh reset, matikan manual |
| `/qa/time/advance` | Mengubah perilaku waktu (hold, refund, sesi, "sudah terbang") | Hanya maju, 1-10080 menit per panggilan. Kembali normal lewat reset |
| Variabel `BUGS` | Mengaktifkan kerentanan dan bug konkurensi sengaja | Hanya lewat env, default kosong, tidak tampil di UI. Penguji yang membaca env atau kode tetap dapat mengetahuinya |
| `GET /qa/bugs` | Menampilkan informasi bug | Hanya `{ "active_count": n }` |

## 7a. Kredensial demo ditampilkan sengaja di UI (keputusan sadar, bukan temuan)
Setelah audit keamanan Desember 2026 menemukan akun seed (`admin@test.local`/
`user@test.local`, password `Test1234!`) masih aktif di deployment publik dan
kredensialnya sudah terbaca di dokumen ini, keputusan proyek: **daripada
menyembunyikan kredensial yang memang untuk latihan QA, tampilkan secara
terbuka di halaman login** (tombol "klik untuk isi otomatis"). Ini konsisten
dengan sifat situs (latihan, bukan produksi nyata, tidak ada data pengguna
asli). Implikasinya: akun `admin@test.local` TIDAK BOLEH pernah diberi akses
ke kemampuan merusak data pengguna lain di luar lingkup QA (lihat §2 dan §7
soal `QA_MODE` yang tetap wajib `false` di deployment publik) — transparansi
kredensial ini hanya aman selama `QA_MODE=false` tetap terjaga.

## 8. Di luar cakupan keamanan MVP
Reset password, verifikasi email, kunci akun, klaim pesanan guest ke akun, enkripsi data paspor, kepatuhan PCI, GDPR, atau regulasi penerbangan asli. Tidak relevan karena tidak ada data atau transaksi nyata.
