# ARCHITECTURE.md

Arsitektur Flight Ticket Sandbox. Acuan kebutuhan: [PRD.md](PRD.md) versi 4 (terutama bagian 7, 8, 11, 14, 15, 19). Desain rinci: [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md). Skema tabel: [DATABASE.md](DATABASE.md). Kontrak endpoint: [API.md](API.md). Menjalankan lokal: [LOCAL_DB.md](LOCAL_DB.md).

## 1. Prinsip

1. **Satu aplikasi, satu database.** Satu proyek Next.js (App Router, TypeScript) berisi UI dan API (route handlers). Satu PostgreSQL 16. Tidak ada layanan lain: tanpa Redis, antrean, worker, email, gateway pembayaran, atau supplier. Alasan: sandbox ini dijalankan sendiri oleh tiap penguji. Semakin sedikit bagian bergerak, semakin cepat siap dipakai dan semakin mudah dipahami.
2. **Satu instance per orang.** Reset, chaos, jam yang dimajukan, dan bug aktif hanya berlaku untuk instance pemiliknya. Server bersama untuk banyak penguji tidak didukung di MVP.
3. **Database adalah satu-satunya sumber state.** Kursi, hold, status pesanan, pengaturan QA, tanggal seed, dan offset jam tersimpan di PostgreSQL. Proses aplikasi boleh dimulai ulang kapan saja tanpa kehilangan data. **Tidak ada cache di memori proses.** Satu-satunya state di luar database adalah pembatas laju (bagian 5.4).
4. **Aturan bisnis hidup di satu lapisan.** Route handler tipis: validasi, otorisasi, panggil service, bentuk respons. Semua aturan (harga, transit, hold, refund, state machine) ada di `lib/domain` dan `lib/services`, sehingga bisa diuji tanpa HTTP.
5. **UI memakai API yang sama dengan yang diuji.** Halaman mengambil data lewat `/api/v1` dari sisi klien. Penguji dapat melihat request di DevTools, dan chaos serta penanganan error berlaku seragam. Konsekuensi: tidak ada SSR data (tidak perlu SEO untuk sandbox), halaman memakai skeleton loading (FR-U2).
6. **Fitur QA mati secara default dan terpisah.** Semua yang hanya untuk latihan (`/qa/*`, chaos, bug sengaja, majukan jam) dikendalikan `QA_MODE` dan `BUGS`. Jalurnya terpisah dari logika bisnis normal lewat satu helper, `isBugActive(id)`.
7. **Jam sistem satu pintu.** Semua kode memakai `clock.now()` (waktu nyata + offset QA) dan **melewatkan waktunya sebagai parameter ke SQL**. Tidak ada `Date.now()` langsung di logika bisnis, dan tidak ada `now()` atau fungsi SQL `app_now()` di kueri bisnis.
8. **Konkurensi ditangani dengan kunci baris pesimistik.** Tidak ada kolom `version`. Urutan pengambilan kunci tunggal dan tetap (bagian 5.2) mencegah deadlock. Perilaku benar di bawah permintaan serentak adalah kebutuhan (FR-X1 sampai FR-X8), bukan sekadar harapan.
9. **Satu fungsi harga.** Quote, pembuatan pesanan, dan opsi pembayaran memakai satu fungsi murni `computeQuote` sehingga angkanya tidak pernah bisa berbeda antar layar.

## 2. Diagram

```
 Browser (penguji)
      |  halaman (Next.js, klien) dan fetch JSON
      v
 +--------------------------------------------------------------+
 |                  Aplikasi Next.js (satu proses)              |
 |                                                              |
 |  app/...                  halaman UI (React, next-intl,      |
 |        |                  localePrefix 'never')              |
 |        v   fetch /api/v1/...                                 |
 |  app/api/v1/**/route.ts   route handler tipis                |
 |        |   withApi(): request_id, origin, chaos, rate limit, |
 |        |   sesi/cookie, validasi Zod, penanganan error       |
 |        v                                                     |
 |  lib/services/*           search, quote, booking, payment,   |
 |        |                  refund, admin, auth, qa            |
 |        v                                                     |
 |  lib/domain/*             pricing, money/fx, itinerary,      |
 |        |                  passengers, refund, booking-state  |
 |        v                                                     |
 |  lib/db/*                 pool pg, withTx(), lockKey(),      |
 |                           kueri SQL                          |
 +--------+-----------------------------------------------------+
          |
          v
 +------------------+
 |  PostgreSQL 16   |  referensi (seed), pesanan, qa_settings
 +------------------+

 Konfigurasi dari lingkungan: DATABASE_URL, JWT_SECRET, QA_MODE, SEED,
 SEED_BASE_DATE, DYNAMIC_PRICING, BUGS, NEXT_PUBLIC_APP_URL
```

## 3. Komponen

| Komponen | Tugas | Teknologi |
|---|---|---|
| UI | Halaman pada peta halaman PRD bagian 5, i18n ID/EN, `data-testid`, skeleton, halaman 404/500, kartu itinerary transit, pilihan metode bayar | Next.js App Router, React, Tailwind, `next-intl` |
| API | Endpoint `/api/v1/*` (daftar di PRD 14.4), `openapi.json` dari `openapi.yaml` | Route handlers Next.js, Zod |
| Services | Orkestrasi use case dan transaksi DB | TypeScript |
| Domain | Fungsi murni: harga, uang, kurs, aturan itinerary, validasi penumpang, refund, transisi status | TypeScript (tanpa I/O) |
| Akses data | Pool koneksi, helper transaksi, `lockKey`, kueri SQL tertulis | `pg` |
| Migrasi dan seed | Skema bertahap dan data referensi deterministik | SQL (`db/migrations`), skrip TypeScript (`db/seed`) |
| Auth | Hash password, JWT sesi, cookie akses guest | argon2, `jose` |
| Konfigurasi | Membaca dan memvalidasi variabel lingkungan saat start | Zod |
| Alat QA | Reset, seed, chaos, majukan jam, penghitung bug aktif | Modul `lib/services/qa`, `lib/bugs.ts` |

Tidak ada komponen untuk: cache bersama, antrean, email, penyimpanan berkas, atau integrasi pihak ketiga. Saldo Platform dan metode pembayaran lain hanyalah nilai pada baris `payments`, bukan integrasi.

## 4. Struktur proyek (usulan)

URL tanpa prefix bahasa. `next-intl` dikonfigurasi dengan `localePrefix: 'never'`, bahasa ditentukan dari cookie `locale` (lalu `Accept-Language`). Karena itu tidak ada folder `[locale]`.

```
app/
  page.tsx                       # beranda + form cari
  flights/page.tsx
  booking/[id]/page.tsx
  booking/[id]/ticket/page.tsx
  manage/page.tsx
  login/page.tsx
  register/page.tsx
  account/bookings/page.tsx
  admin/bookings/page.tsx
  admin/bookings/[id]/page.tsx
  admin/qa/page.tsx
  help/page.tsx
  not-found.tsx
  error.tsx
  api/v1/
    airports/route.ts
    flights/search/route.ts
    flights/quote/route.ts
    bookings/route.ts
    bookings/lookup/route.ts
    bookings/[id]/route.ts
    bookings/[id]/passengers/route.ts
    bookings/[id]/payment-options/route.ts
    bookings/[id]/pay/route.ts
    bookings/[id]/cancel/route.ts
    bookings/[id]/refund-request/route.ts
    bookings/[id]/ticket/route.ts
    auth/{register,login,logout}/route.ts
    me/route.ts   me/bookings/route.ts
    admin/bookings/route.ts   admin/bookings/[id]/route.ts
    admin/bookings/[id]/refund/{approve,reject}/route.ts
    qa/{reset,seed,chaos,bugs}/route.ts   qa/time/advance/route.ts
    health/route.ts
    openapi.json/route.ts        # membaca openapi.yaml di akar repo
components/                      # komponen UI bersama (dengan data-testid)
lib/
  api/                           # withApi, AppError, request-id, rate-limit, chaos
  auth/                          # jwt, cookies, konteks sesi, canAccessBooking
  config.ts                      # env tervalidasi
  clock.ts                       # clock.now() = waktu nyata + offset QA
  bugs.ts                        # parse BUGS, isBugActive(id)
  db/                            # pool, withTx, lockKey, kueri per tabel
  domain/                        # pricing, money, fx, itinerary, passengers, refund, booking-state
  services/                      # search, quote, booking, payment, refund, admin, auth, qa
  i18n/                          # pesan ID/EN
db/
  migrations/                    # 0001_*.sql, berurutan
  seed/                          # airports.json, airlines.json, routes.json, fx.json, generate.ts
  scripts/                       # migrate, seed
tests/
  unit/  integration/  e2e/
openapi.yaml
facilitator/                     # TIDAK ikut paket penguji (kunci jawaban, rubrik)
```

Aturan ketergantungan: `app/` memakai `lib/services` dan `components`. `lib/services` memakai `lib/domain` dan `lib/db`. `lib/domain` tidak boleh mengimpor `lib/db`, `lib/api`, atau `next/*` (supaya murni dan mudah diuji). `lib/domain/pricing` dan `lib/domain/itinerary` tidak membaca jam sendiri, jam dan tanggal acuan masuk lewat parameter.

## 5. Lapisan lintas-bidang

### 5.1 Wrapper `withApi`
Setiap route handler dibungkus `withApi`. Urutan kerjanya:
1. Ambil atau buat `request_id` (`X-Request-Id` pada respons). Baca `qa_settings` (offset jam, `session_epoch`, chaos, `seed_base_date`) dengan satu kueri dan bentuk `clock` untuk request ini.
2. (Tidak diterapkan) Pemeriksaan `Origin` ditunda: cookie `SameSite=Lax` cukup untuk instance lokal satu orang. Pasang bila sandbox dipublikasikan.
3. Terapkan chaos (latensi dan error 500 acak), kecuali untuk `/qa/*`, `/auth/*`, dan `/health`.
4. Terapkan pembatas laju untuk rute yang ditandai (login, pencarian, lookup).
5. Baca cookie `session` dan `booking_access`. Bandingkan `session_epoch` di tiap cookie dengan nilai di `qa_settings`:
   - Rute yang **butuh login**: epoch beda atau token kedaluwarsa menghasilkan 401 `UNAUTHENTICATED`. Cookie `booking_access` basi dianggap tidak ada (dihapus lewat `Set-Cookie`), sehingga pesanan menjawab 404.
   - Rute **publik** (termasuk `POST /bookings`, `/flights/*`, `/auth/login`, `/bookings/lookup`): cookie dengan epoch lama **diperlakukan sebagai tidak ada** dan dihapus lewat `Set-Cookie` pada respons. Pengguna dengan cookie basi tetap dapat login dan mencari.
6. Validasi input dengan Zod.
7. Jalankan handler. Tangkap `AppError` dan ubah menjadi `{ code, message, details, request_id }` dengan status HTTP dari tabel PRD 14.6. Galat lain menjadi `INTERNAL_ERROR` tanpa membocorkan detail.
8. Tulis satu baris log terstruktur.

### 5.2 Transaksi dan urutan kunci
Helper `withTx(fn)` membuka transaksi `READ COMMITTED`, melakukan `COMMIT`, atau `ROLLBACK` bila galat. Deadlock (`40P01`) dan kegagalan serialisasi (`40001`) diulang hingga 3 kali sebagai jaring pengaman. Tiap pengulangan dicatat di log (`deadlock_retry`) dan tes konkurensi menegaskan jumlahnya nol, supaya pengulangan tidak menutupi pelanggaran urutan kunci.

**Urutan kunci global (satu arah, tidak boleh dilanggar):**
1. Kunci advisory per pemilik (`lockKey('owner', ownerKey)`), hanya untuk pembuatan pesanan.
2. Baris `bookings` (`SELECT ... FOR UPDATE`). Bila lebih dari satu: urut `id` menaik, dan sapuan hold memakai `SKIP LOCKED`.
3. Baris `flights`, selalu **urut `id` menaik**, lewat `UPDATE` bersyarat untuk kursi.

Fungsi `lockKey(scope, id)` = `hashtextextended(scope || ':' || id, 0)` dipakai untuk semua kunci advisory. Aturan dan skenario lengkapnya ada di [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) bagian 8.

### 5.3 Jam sistem
`clock.now()` mengembalikan waktu nyata ditambah `qa_settings.time_offset_minutes`. Nilai offset dibaca dari database pada awal tiap request dan dipakai seragam selama request itu. Offset hanya bertambah (`POST /qa/time/advance`) dan kembali ke nol saat reset. Verifikasi `exp` JWT juga memakai `clock.now()` sehingga kedaluwarsa sesi 8 jam dapat diuji dengan memajukan jam.

### 5.4 Pembatas laju
Peta di memori proses, jendela 1 menit, per IP: login 5/menit, pencarian 60/menit, `/bookings/lookup` 10/menit (PRD FR-A6). Ini satu-satunya state di memori. Konsekuensinya: hitungan hilang saat proses dimulai ulang dan terpisah per proses, diterima untuk sandbox.

## 6. Model data (ringkas)

Skema lengkap dan DDL ada di [DATABASE.md](DATABASE.md). Ringkasan 12 tabel:

| Kelompok | Tabel | Catatan |
|---|---|---|
| Referensi (seed) | `airports` (`is_hub`), `airlines`, `flights`, `fx_rates` | Dibuat generator deterministik (`SEED`, `SEED_BASE_DATE`). Itinerary transit **tidak disimpan**, dihitung saat pencarian dari penerbangan langsung |
| Pengguna | `users` (`is_seed`) | Peran `user`/`admin`, bahasa dan mata uang pilihan |
| Transaksi | `bookings`, `booking_segments`, `passengers`, `payments`, `booking_status_history` | Pesanan memuat snapshot harga (`price_breakdown`) dan penerbangan |
| Operasional | `audit_logs`, `qa_settings` | `qa_settings` satu baris: chaos, offset jam, `session_epoch`, `seed_base_date` |

Relasi inti: `bookings` 1-N `booking_segments` (1 sampai 6 segmen, `trip` = `outbound`/`return`, `position` berurutan di seluruh pesanan), 1-N `passengers`, 1-N `payments` (praktis 1), 1-N `booking_status_history`. Setiap segmen menunjuk satu baris `flights` (sudah per kabin). Uang selalu integer satuan terkecil + kode mata uang. Waktu `timestamptz` UTC. `payments` tidak memakai indeks unik per pesanan (agar bug `double_pay` dapat dibuat). `bookings` tidak memakai kolom `version`.

## 7. State machine pesanan

Status: `PENDING`, `TICKETED`, `EXPIRED`, `CANCELLED`, `REFUND_REQUESTED`, `REFUNDED`.

```
PENDING --bayar--> TICKETED --ajukan refund--> REFUND_REQUESTED --setuju--> REFUNDED
   |                  ^                              |
   |--hold habis--> EXPIRED                          |--tolak--> TICKETED
   |--batal-------> CANCELLED
```

| Dari | Ke | Pemicu | Syarat |
|---|---|---|---|
| `PENDING` | `TICKETED` | Bayar (dengan metode) | Hold aktif, penumpang dan kontak lengkap dan valid |
| `PENDING` | `EXPIRED` | Hold habis (dideteksi malas) | `hold_expires_at <= clock.now()` |
| `PENDING` | `CANCELLED` | Pembeli membatalkan | Hold aktif |
| `TICKETED` | `REFUND_REQUESTED` | Pembeli ajukan refund | Segmen pertama belum berangkat |
| `REFUND_REQUESTED` | `REFUNDED` | Admin setuju | - |
| `REFUND_REQUESTED` | `TICKETED` | Admin tolak | Alasan wajib |

Aturan:
- Perubahan status hanya lewat satu fungsi di `lib/domain/booking-state` yang menolak transisi di luar tabel (`INVALID_STATE`).
- Perubahan status selalu terjadi di bawah kunci baris pesanan, dengan kondisi status pada `UPDATE` (`WHERE status = <status asal>`). Itu yang membuat balapan antar aksi aman (FR-X3, FR-X5, FR-X7).
- Setiap transisi menulis satu baris `booking_status_history` (dengan `actor_type`) dalam transaksi yang sama.
- Kursi (semua segmen) dikembalikan pada transisi ke `EXPIRED`, `CANCELLED`, `REFUNDED`, **tepat sekali**, di transaksi yang sama dengan perubahan status.
- Pesanan `EXPIRED`: `GET` tetap 200, aksi pengubah menjawab `HOLD_EXPIRED` (410).
- "Sudah terbang" bukan status. Nilainya dihitung dari jadwal segmen pertama dan `clock.now()`.

## 8. Alur utama

### 8.1 Cari (termasuk transit)
1. Klien mengirim `POST /flights/search` (satu arah per panggilan).
2. `withApi` menerapkan pembatas laju. Service menjalankan **sapuan hold kedaluwarsa** (8.5) agar kursi akurat.
3. Service memvalidasi aturan FR-S3 dan menghitung itinerary dari penerbangan langsung: langsung, 1 transit, dan 2 transit hanya lewat hub dengan aturan FR-S12 (algoritma di SYSTEM_DESIGN bagian 4).
4. Harga mulai dari dihitung untuk tiap itinerary, filter dan sortir diterapkan, hasil dibatasi 100 itinerary.
5. Pada round-trip, daftar pulang hanya diminta setelah itinerary pergi dipilih, dengan batas keberangkatan minimal 2 jam setelah segmen terakhir itinerary pergi tiba.

### 8.2 Quote dan pesan
1. Klien memanggil `POST /flights/quote` dengan id penerbangan terpilih per arah. Server memuat ulang penerbangan, memeriksa ulang aturan itinerary, dan mengembalikan rincian harga serta `total_amount` (total ringkasan).
2. Klien membuat pesanan lewat `POST /bookings` dengan `itineraries` dan `quoted_total`.
3. Dalam satu transaksi: kunci advisory pemilik, cek batas 3 `PENDING`, hitung ulang harga (beda dari `quoted_total`: `PRICE_CHANGED` dengan total baru), kurangi kursi tiap segmen secara atomik urut `id` (satu segmen gagal: `SOLD_OUT` dan seluruh transaksi dibatalkan), buat `bookings`, `booking_segments`, dan riwayat status.
4. Respons memuat `id`, PNR, `hold_expires_at`. Cookie akses ditambah untuk pesanan itu, dan `guest_id` dibuat bila perlu.
5. Klien mengisi penumpang dan kontak (`PUT /bookings/{id}/passengers`), yang mengganti seluruh daftar dengan validasi PRD bagian 8.

### 8.3 Bayar dengan metode
1. Halaman pesanan memanggil `GET /bookings/{id}/payment-options` dan menampilkan tiap metode dengan biaya tambahan dan total bayar. Mengganti pilihan hanya mengubah tampilan.
2. Pembeli menekan tombol dan klien mengirim `POST /bookings/{id}/pay` dengan `method`.
3. Satu transaksi: kunci baris pesanan, cek kepemilikan, jika sudah `TICKETED` kembalikan pembayaran yang ada (200, abaikan `method` baru), cek hold, cek penumpang dan kontak lengkap, hitung biaya metode dari `T0` terkunci, buat `payments` (`paid`), nomor tiket per penumpang, ubah ke `TICKETED`, tulis riwayat.
4. Klien diarahkan ke e-ticket.

### 8.4 Pembatalan
`POST /bookings/{id}/cancel`: di bawah kunci pesanan, status harus `PENDING`, lalu kursi semua segmen kembali, status `CANCELLED`, riwayat.

### 8.5 Hold kedaluwarsa (malas, tanpa worker)
Tidak ada proses latar belakang. Hold dilepas saat:
- **Sapuan global** di awal pencarian dan pembuatan pesanan, dijalankan di transaksi tersendiri sebelum logika utama: mengubah semua `PENDING` dengan `hold_expires_at <= clock.now()` menjadi `EXPIRED` dan mengembalikan kursinya (kunci pesanan dengan `SKIP LOCKED`, lalu kunci penerbangan urut `id`).
- **Akses langsung** ke pesanan: bila hold sudah habis, pesanan dijadikan `EXPIRED` dulu (transaksi di-commit), kursi dikembalikan, baru menjawab `HOLD_EXPIRED` untuk aksi pengubah, atau data apa adanya (status `EXPIRED`, 200) untuk pembacaan.

Sapuan aman dijalankan bersamaan dan berulang: tiap pesanan kedaluwarsa tepat sekali karena transisi dijaga kondisi status di bawah kunci baris.

### 8.6 Refund
1. Pembeli: `POST /bookings/{id}/refund-request` dengan alasan. Service memeriksa status `TICKETED`, menghitung persentase dari keberangkatan segmen pertama (100%, 50%, atau `REFUND_NOT_ALLOWED` bila sudah berangkat), menghitung nominal = `total_amount` x persen (tanpa biaya metode), menyimpan di `payments`, mengubah ke `REFUND_REQUESTED`.
2. Admin: setuju mengubah ke `REFUNDED`, mengembalikan kursi semua segmen sekali, menandai pembayaran `refunded`. Tolak (alasan wajib) mengembalikan ke `TICKETED` dan mengosongkan kolom refund. Keduanya menulis `audit_logs`.

### 8.7 Akses pesanan guest (`/manage`)
1. Klien mengirim `POST /bookings/lookup` dengan PNR dan email.
2. Cocok (email tidak peka huruf besar/kecil): id pesanan ditambahkan ke cookie bertanda tangan `booking_access` dan data pesanan dikembalikan. Tidak cocok: pesan generik "Pesanan tidak ditemukan" yang sama untuk PNR yang tidak ada maupun email yang salah.
3. Setelah itu browser memiliki hak sama seperti pemilik atas pesanan tersebut (lihat, bayar, batal, tiket, refund).
4. Pesanan milik orang lain pada endpoint pemilik dijawab 404 (FR-A8).

### 8.8 Reset dan seed (QA)
1. **Reset** (`POST /qa/reset`, `QA_MODE=true`): satu transaksi menghapus data transaksi dan pengguna non-seed, memulihkan pengguna seed, mengembalikan `seats_left` ke `seats_total`, menyetel offset jam ke 0, dan **menaikkan `session_epoch`**. Reset **tidak** membangkitkan ulang data referensi dan **tidak** mengubah pengaturan chaos.
2. **Seed** (`POST /qa/seed`): menjalankan reset, lalu membangkitkan ulang data referensi (bandara, maskapai, penerbangan, kurs) dari `SEED` dan `SEED_BASE_DATE`, dan menyimpan tanggal acuan di `qa_settings.seed_base_date`.
3. Semua JWT sesi lama ditolak (401 di rute yang butuh login) dan cookie akses lama dianggap tidak ada (pesanan: 404) pada request berikutnya (publik: diperlakukan tanpa cookie). UI mengarahkan ke login.

## 9. Fitur QA (lintas lapisan)

| Fitur | Mekanisme |
|---|---|
| `QA_MODE` | Bila bukan `true`, semua `/qa/*` menjawab 404 dan panel `/admin/qa` tidak tampil. Dicek di tiap handler `/qa/*`. Bila `true` bersama `NODE_ENV=production`, aplikasi hanya mencetak peringatan di log saat start. Default mati |
| `BUGS` | Variabel lingkungan berisi id bug dipisah koma. Dibaca sekali saat start. Id yang tidak dikenal menghentikan start dengan pesan jelas. Kode memanggil `isBugActive('id')` di titik bug. Panel, `GET /qa/bugs`, dan log hanya menampilkan **jumlah** bug aktif, tidak pernah namanya. Perubahan butuh restart |
| Chaos | Baris `qa_settings`: `latency_ms`, `error_rate`, `price_drift_pct`. Diterapkan oleh `withApi` pada endpoint selain `/qa/*`, `/auth/*`, `/health`. Tidak ikut direset |
| Majukan jam | `POST /qa/time/advance {minutes}` (1-10080) menambah `time_offset_minutes`. Dipakai `clock.now()` untuk hold, refund, sesi, "sudah terbang", dan harga dinamis |
| Reset dan seed | Bagian 8.8 |
| `session_epoch` | Angka di `qa_settings`, tertanam di JWT sesi dan cookie akses. Kenaikan membatalkan semua sesi lama |
| `DYNAMIC_PRICING` | Mengganti tanggal acuan harga dari `qa_settings.seed_base_date` (statis) ke `clock.now()` |
| Bug konkurensi | Cabang `INTENTIONAL-BUG` yang melepas kunci atau jaga status di jalur tertentu (`race_oversell`, `race_pending_limit`, `race_seat_double_release`, `double_pay`). Jalur benar tidak berubah saat bug mati |

Daftar bug dan kunci jawaban ada di PRD bagian 11 dan folder `facilitator/`.

## 10. Keamanan (ringkas)
Detail di [SECURITY.md](SECURITY.md). Hal arsitektural:
- Cookie sesi dan akses `HttpOnly`, `SameSite=Lax`, `Secure` saat HTTPS. Cookie `guest_id` berupa uuid acak tanpa tanda tangan. Cookie `locale` untuk bahasa.
- Password argon2. JWT HS256 dengan `JWT_SECRET`. Masa berlaku sesi 8 jam, diverifikasi dengan `clock.now()`.
- Fungsi `canAccessBooking` dipakai semua endpoint pesanan. Bila gagal: 404 (bukan 403). Admin memakai endpoint `/admin/*` sendiri.
- Semua input divalidasi di batas API (Zod). SQL selalu berparameter.
- Aplikasi menolak start jika `JWT_SECRET` kosong atau `SEED_BASE_DATE` tidak valid. `QA_MODE=true` bersama `NODE_ENV=production` hanya memberi peringatan.

## 11. Deployment

| Mode | Cara |
|---|---|
| Pengembangan lokal | `docker compose up -d` (PostgreSQL saja), lalu `npm run dev`. `npm run dev` menjalankan migrasi dan, bila database kosong, seed otomatis. `npm run db:migrate` dan `npm run db:seed` tetap tersedia untuk manual |
| Uji | Database terpisah `flight_sandbox_test`, dibuat oleh skrip init di compose, dibersihkan lewat service reset yang sama |
| Distribusi ke penguji | `npm run build` lalu `npm start`. Opsional: Docker image berisi aplikasi (belum diputuskan, lihat bagian 13) |

Konfigurasi hanya dari lingkungan (`.env`, contoh di `.env.example` dengan `SEED_BASE_DATE` terisi): `DATABASE_URL`, `JWT_SECRET`, `QA_MODE`, `SEED`, `SEED_BASE_DATE`, `DYNAMIC_PRICING`, `BUGS`, `NEXT_PUBLIC_APP_URL`. Satu proses aplikasi dan satu database sudah cukup. Tidak ada kebutuhan penskalaan. Ukuran pool koneksi minimal 10 agar tes konkurensi dapat memicu permintaan serentak yang sebenarnya.

## 12. Observabilitas
- Satu baris log JSON per request: `request_id`, metode, path, status, durasi, `user_id` bila ada, kode error bila ada.
- Log transisi status pesanan dengan `booking_id`, status lama dan baru. Log sapuan hold (jumlah pesanan), reset dan seed (durasi), dan `deadlock_retry`.
- Log start: `QA_MODE`, `DYNAMIC_PRICING`, jumlah bug aktif (tanpa nama), `SEED`, `SEED_BASE_DATE`, peringatan bila `QA_MODE` bersama production.
- Data pribadi di log hanya email bila perlu. Data paspor dan isi alasan refund tidak dicatat. Tidak pernah mencatat password, token, isi `BUGS`, atau id bug.
- `GET /health` memeriksa koneksi database dan mengembalikan `{ "status": "ok" }` atau 503.
- Tidak ada sistem metrik dan alert terpisah. Untuk latihan, log dan tabel `audit_logs` dan `booking_status_history` sudah cukup.

## 13. Keputusan terbuka

| Topik | Pilihan | Dampak |
|---|---|---|
| Paket untuk penguji | Repo salinan tanpa `facilitator/` dan tanpa komentar `INTENTIONAL-BUG`, atau Docker image terbangun | Menentukan apakah penguji dapat membaca kunci jawaban dari kode atau `.env`. Lihat risiko di SYSTEM_DESIGN bagian 15 |
| Library zona waktu | Luxon, date-fns-tz, atau `Intl` bawaan | Kebenaran jam tiba lintas zona dan hari lokal bandara (bug `tz_wrong`) |
| Library data fetching di klien | `fetch` biasa atau TanStack Query | Hanya memengaruhi UI |
| Cara memicu konkurensi di kelas | Skrip bawaan, atau penguji memakai alat sendiri (curl paralel, k6) | Menentukan perlunya skrip bantu di repo (PRD 16) |
