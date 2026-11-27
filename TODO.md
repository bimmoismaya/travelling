# TODO: Flight Ticket Sandbox

Checklist pengerjaan berdasarkan [PRD.md](PRD.md) versi 4, bagian 13 (rencana fase). Rujukan: `FR-*` = kebutuhan fungsional (PRD bagian 7), `AC-*` = kriteria penerimaan (PRD bagian 18), `Bug` = katalog PRD bagian 11, `L*` = latihan PRD 17.2, "PRD 19" = keputusan hasil pemeriksaan silang.

Urutan: **Fondasi dikerjakan pertama** karena semua fase bergantung padanya. Lalu Fase 1 sampai 8 dari yang tersulit ke termudah (kesulitan menurun: 5, 4, 3, 3, 2, 2, 1, 1), kesulitan ditulis di tiap fase. Bila ada dependensi, Fondasi selalu mendahului, dan bug katalog (Fase 8) bergantung pada fitur yang dibuat di fase sebelumnya.

## Fondasi (sulit 3, dikerjakan pertama)
- [x] Inisialisasi repo: Next.js (App Router) + TypeScript + Tailwind, lint, format, Vitest, Playwright
- [x] `docker-compose.yml` hanya PostgreSQL 16 (bind `127.0.0.1`), skrip init `db/init/01-test-db.sql` yang membuat database tes `flight_sandbox_test`
- [x] `.env.example` tanpa nilai rahasia dengan variabel: `DATABASE_URL`, `JWT_SECRET`, `QA_MODE`, `SEED`, `SEED_BASE_DATE` (wajib, `YYYY-MM-DD`), `DYNAMIC_PRICING`, `BUGS`, `NEXT_PUBLIC_APP_URL`; validasi env saat start (seed ditolak bila `SEED_BASE_DATE` kosong atau salah format)
- [x] Koneksi `pg`, skrip `db:migrate` dan `db:seed`; `npm run dev` menjalankan migrasi dan seed otomatis bila database kosong (PRD 19 #17)
- [x] Migrasi 12 tabel (PRD 14.3): `users`, `airports`, `airlines`, `flights`, `bookings`, `booking_segments`, `passengers`, `payments`, `booking_status_history`, `fx_rates`, `audit_logs`, `qa_settings`
  - [x] `users.is_seed`, `airports.is_hub`, `fx_rates.minor_units`, kabin `flights` hanya `economy`/`premium`/`business`
  - [x] `bookings`: `adult_count`/`child_count`/`infant_count`, `price_breakdown` (jsonb), `total_amount`, `currency`, `fx_rate`, `guest_id`, kontak nullable sampai bayar, kolom refund (`refund_reason`, `refund_requested_at`, `refund_decision_reason`); **tanpa** `version`, **tanpa** `access_token_hash`, **tanpa** CHECK komposisi penumpang
  - [x] `booking_segments`: `trip` (`outbound`/`return`), `position` 1-6, `seats`, snapshot penerbangan dan harga
  - [x] `passengers.ticket_number` unik dari sequence `ticket_number_seq`, `passport_last4`
  - [x] `payments`: `method` (`platform_balance`/`card`/`bank_transfer`/`ewallet`), `amount`, `surcharge_amount`, `status` (`paid`/`refunded`), `refund_amount`, `refund_percent`; **tanpa** `UNIQUE(booking_id)`
  - [x] `booking_status_history.actor_type` (`user`/`guest`/`admin`/`system`) selalu diisi
  - [x] `qa_settings` satu baris: `latency_ms`, `error_rate`, `price_drift_pct`, `time_offset_minutes`, `session_epoch`, `seed_base_date`
  - [x] Indeks pencarian (rute, kabin, `depart_at`), indeks parsial `PENDING`, indeks PNR dan email
- [x] **Seed deterministik** (`SEED=42`, `SEED_BASE_DATE`; PRD bagian 10)
  - [x] ~300 bandara (`db/seed/airports.json`) dan ~40 maskapai (`airlines.json`); ~28 hub (`is_hub`)
  - [x] **Jaringan rute hub:** ~150 pasangan rute dua arah antar hub di `db/seed/routes.json` (daftar tetap, bukan acak)
  - [x] Generator penerbangan: 1-3 per hari per arah per rute, jendela 30 hari (`SEED_BASE_DATE` sampai +29), tiga baris kabin per penerbangan, durasi jarak/800 km/jam + 30 menit, harga dan kursi sesuai PRD 10, ~54.000 baris
  - [x] 8 mata uang kurs tetap
  - [x] Akun uji `user@test.local` dan `admin@test.local` (password `Test1234!`, `is_seed`)
  - [x] Simpan `seed_base_date` di `qa_settings`
  - [x] Tes: seed dua kali dengan input sama menghasilkan data identik
- [x] `clock.now()` (jam sistem + `time_offset_minutes`) sebagai satu-satunya sumber waktu logika bisnis; tanpa `app_now()` (PRD 19 #9)
- [x] Fungsi pembantu `lockKey(scope, id)` (`hashtextextended(scope || ':' || id, 0)`) (PRD 19 #29)
- [x] Pembaca bug `isBugActive(id)` dari env `BUGS` (kerangka; detail di Fase 3)
- [x] Auth dasar: hash argon2, JWT cookie `HttpOnly` `SameSite=Lax` 8 jam memuat `session_epoch`, verifikasi `exp` dengan `clock.now()`
- [x] Penanganan cookie dengan `session_epoch` lama: diabaikan dan dihapus di endpoint publik, 401 di endpoint yang butuh login (PRD 19 #4)
- [x] Util umum: format error `{ code, message, details, request_id }`, tabel kode error dan status HTTP (PRD 14.6), `request_id`, log terstruktur tanpa data pribadi
- [x] Pembatas laju di memori (login 5/menit, pencarian 60/menit, lookup 10/menit per IP) (FR-A6)
- [x] Penanganan `QA_MODE`: pengecekan saat start (peringatan bila bersama `NODE_ENV=production`) dan guard untuk `/qa/*`
- [x] Kerangka UI: layout, banner "Situs latihan, bukan tiket asli", pemilih bahasa (cookie `locale`) dan mata uang, i18n `next-intl` dengan `localePrefix: 'never'`
- [x] Kerangka `openapi.yaml` di akar repo dan rute `/api/v1/openapi.json`
- [x] `GET /health`: `SELECT 1`, respons `{ "status": "ok" }` atau 503, tanpa chaos
- [x] Pool `pg` >= 10, `lock_timeout`, dan `deadlock_retry` (ulang seluruh transaksi saat deadlock 40P01)
- [ ] Pembantu invarian kursi (DATABASE 5.9) untuk dipakai tes konkurensi

## Fase 1: Harga, pesanan multi-segmen, penguncian, bayar (sulit 5)
**Harga (PRD 8)**
- [ ] Satu fungsi harga bersama untuk quote, pembuatan pesanan, dan opsi pembayaran (USD sen integer)
  - [ ] Tarif per penumpang per segmen = `base_price` x faktor hari x faktor tipe, dibulatkan setengah ke atas ke sen
  - [ ] Faktor hari (>=60: 0,90; 30-59: 1,00; 14-29: 1,10; 7-13: 1,25; <7: 1,50) dengan tanggal acuan `seed_base_date` atau jam sistem bila `DYNAMIC_PRICING=true`
  - [ ] Pajak 10% **sekali** untuk seluruh pesanan; biaya layanan USD 3 per penumpang non-bayi **per segmen**
  - [ ] **Biaya platform** = max(round(2,5% x (tarif + pajak + layanan)), 200 sen), sekali per pesanan (AC-18)
  - [ ] `T0` total USD; konversi dan pembulatan sekali ke `total_amount`; kurs terkunci; `price_breakdown`
  - [ ] Baris tampilan dikonversi sendiri, baris "Pembulatan" bila ada selisih (AC-15)
  - [ ] Harga mulai dari di hasil pencarian = tarif + pajak + layanan itinerary itu saja
- [ ] `POST /flights/quote`: ringkasan harga dari `itineraries` (id penerbangan) tanpa harga dari klien
- [ ] Tes unit: tarif, faktor, pajak sekali, layanan per segmen (AC-17), biaya platform termasuk minimum dan 2,5% (AC-18), kurs dan pembulatan JPY/IDR, baris Pembulatan

**Pesanan dan hold**
- [ ] Service pesanan tunggal dengan state machine: `PENDING`, `TICKETED`, `EXPIRED`, `CANCELLED`, `REFUND_REQUESTED`, `REFUNDED` (PRD 14.2); tiap transisi menulis `booking_status_history`
- [ ] FR-B1, FR-B3, FR-B11: `POST /bookings` membuat `PENDING` multi-segmen (1-6), hold 15 menit, kursi non-bayi dikurangi atomik per segmen, semua segmen berhasil atau tidak ada yang tertahan; `SOLD_OUT` bila ada segmen kurang (AC-3, AC-4)
- [ ] FR-B2: hitung ulang harga di server, bandingkan dengan `quoted_total`, `PRICE_CHANGED` + total baru bila beda
- [ ] FR-B12: batas 3 `PENDING` per user atau `guest_id` dengan kunci advisory (`TOO_MANY_PENDING`) (AC-9)
- [ ] FR-B10: pelepasan hold malas (awal pencarian, pembuatan pesanan, akses pesanan); `hold_expires_at <= sekarang` kedaluwarsa; aksi pengubah `HOLD_EXPIRED` (410), `GET` 200 (AC-8)
- [ ] FR-B9: `POST /bookings/{id}/cancel` untuk `PENDING`, kursi semua segmen kembali
- [ ] FR-B5, FR-B6: `PUT /bookings/{id}/passengers` dengan validasi penumpang dan kontak (PRD 8; kontak wajib sebelum bayar), `PASSENGERS_INCOMPLETE`
- [ ] FR-B8: PNR 6 karakter, cookie `booking_access` (bertanda tangan, maks 20, 7 hari, memuat `session_epoch`) dan `guest_id` (tidak ditandatangani)
- [ ] `GET /bookings/{id}`: kepemilikan (user atau cookie akses), bukan pemilik: 404 (FR-A8)

**Metode bayar dan tombol Bayar**
- [ ] FR-P8: `GET /bookings/{id}/payment-options` (metode, biaya tambahan, total bayar tiap metode)
- [ ] Biaya metode dari `T0`: `platform_balance` 0, `card` 2,9%, `ewallet` 1,5%, `bank_transfer` USD 1,00; total bayar dikonversi sekali; `surcharge_amount` = total bayar - `total_amount` (AC-19)
- [ ] FR-P1 sampai FR-P7: `POST /bookings/{id}/pay` dengan `method`; satu transaksi: kunci baris pesanan, baris `payments` `paid`, status `TICKETED`, nomor tiket per penumpang, riwayat status (AC-5, AC-7)
  - [ ] Bayar ulang pada `TICKETED`: 200 dengan pembayaran yang ada, abaikan `method` baru, tetap satu baris `payments` (AC-6)
  - [ ] Metode tidak dikenal: `VALIDATION_FAILED`
- [ ] UI `/booking/[id]`: form penumpang dan kontak, ringkasan harga lengkap (FR-B7), hitung mundur (FR-B4), pilihan metode dengan biaya dan total bayar yang berubah tanpa memuat ulang (FR-U8), tombol Bayar dengan keterangan simulasi dan nonaktif setelah klik

**Konkurensi (FR-X; PRD 7.11)**
- [ ] Kunci baris pesimistik (`SELECT ... FOR UPDATE`) untuk semua perubahan status; tanpa `version`
- [ ] Pengurangan kursi `UPDATE ... WHERE seats_left >= n` per segmen; kunci dan pengurangan berurutan menurut id penerbangan
- [ ] Tes konkurensi (database nyata, permintaan paralel):
  - [ ] FR-X1: dua pesanan serentak untuk kursi terakhir, satu sukses satu `SOLD_OUT`, `seats_left` tidak negatif (AC-21)
  - [ ] FR-X2: dua `/pay` serentak, satu baris `payments`, dua respons 200 sama (AC-22)
  - [ ] FR-X3: `/pay` vs `/cancel` serentak, satu menang, lawan `INVALID_STATE`, kursi konsisten (AC-23)
  - [ ] FR-X4: `/pay` vs hold habis (sapu) serentak, konsisten
  - [ ] FR-X5: persetujuan/penolakan refund serentak (dikerjakan bersama Fase 4)
  - [ ] FR-X6: empat pesanan serentak oleh pengguna/guest yang sama, maksimal 3 `PENDING` (AC-24)
  - [ ] FR-X7: sapu hold vs batal serentak, kursi kembali sekali
  - [ ] FR-X8: dua pesanan multi-segmen serentak dengan urutan segmen berlawanan, tanpa deadlock
- [ ] Tes unit: state machine, validasi penumpang (usia, paspor internasional, komposisi), metode bayar
- [ ] Tes integrasi: hold habis, batas `PENDING`, all-or-nothing multi-segmen, bayar ganda

## Fase 2: Pencarian dan itinerary transit (sulit 4)
- [ ] FR-S1: `GET /airports?q=` autocomplete (min 2 karakter, maks 10)
- [ ] FR-S2, FR-S3: form dan validasi pencarian (min 1 dewasa, bayi <= dewasa, total <= 9, asal != tujuan, tanggal >= hari ini menurut tanggal lokal bandara asal, tanggal pulang >= pergi) (AC-2)
- [ ] `POST /flights/search` satu arah per panggilan; `leg: "return"` dengan jeda minimal 2 jam setelah segmen terakhir itinerary pergi (UTC) (FR-S5); respons memuat `schedule_from` dan `schedule_until` dihitung dari data (tanpa cache memori)
- [ ] **Itinerary transit (FR-S12):** dibangun dari penerbangan langsung saat pencarian; hanya lewat hub; bandara transit sama; transit 60-480 menit (UTC); kabin sama; bandara tidak berulang; durasi total <= 36 jam; 0 sampai 2 transit (AC-16)
- [ ] FR-S4: tampilan itinerary: tiap segmen, bandara dan lama transit, jumlah transit, durasi total, bagasi (nilai terkecil), sisa kursi terkecil bila <= 5, harga mulai dari (AC-1)
- [ ] FR-S6, FR-S7: filter (transit maks, harga maks, maskapai, jam berangkat pertama, bagasi) dan sortir (termurah, tercepat = durasi total, berangkat paling awal) dengan tie-break stabil (harga, jam berangkat, id segmen pertama)
- [ ] FR-S13: batas 100 itinerary setelah filter dan sortir; itinerary langsung tidak tergeser tanpa alasan
- [ ] FR-S8, FR-S9, FR-S10: keadaan kosong; sembunyikan itinerary yang kursinya kurang; pesan "Jadwal tersedia dari ... sampai ..." di luar jendela
- [ ] FR-S11: parameter pencarian di URL
- [ ] FR-U8 (bagian pencarian): tampilan segmen dan lama transit di kartu hasil
- [ ] Indeks pencarian dan cek `EXPLAIN ANALYZE` untuk pencarian langsung dan transit; target p95 < 1 dtk (PRD 9)
- [ ] Tes unit dan integrasi: validasi, aturan round-trip, aturan transit (batas 59/60/480/481 menit, durasi total, hub, tidak berulang), filter, sortir (AC-15 harga konsisten)

## Fase 3: Alat QA dan mekanisme bug (sulit 3)
- [ ] Mekanisme `BUGS`: baca env saat start, `isBugActive(id)`, default kosong, tanpa bocor ke UI, respons, header, atau log (FR-Q4)
- [ ] FR-Q1: `POST /qa/reset`: hapus data transaksi dan user non-seed, kembalikan akun seed, `seats_left` = `seats_total`, offset jam 0, naikkan `session_epoch`; **tidak** membangkitkan ulang data referensi, **tidak** mengubah chaos (AC-14)
- [ ] FR-Q2: `POST /qa/seed` membangkitkan ulang data referensi (didahului reset), menyimpan `seed_base_date`
- [ ] FR-Q3: `GET/PUT /qa/chaos`: `latency_ms`, `error_rate` (tidak untuk `/qa/*` dan auth), `price_drift_pct` (satu kali `PRICE_CHANGED`, lalu harga baru diterima)
- [ ] FR-Q5: `POST /qa/time/advance` (menit 1-10080, maju saja) dan pemakaian offset di hold, refund, sesi, "sudah terbang", harga dinamis
- [ ] FR-Q6: simpan pengaturan di `qa_settings`
- [ ] `GET /qa/bugs` hanya `{ "active_count": n }`
- [ ] Panel `/admin/qa` (hanya `QA_MODE=true`, admin) menampilkan jumlah bug aktif, tidak menampilkan nama; 404 bila mati
- [ ] Tes: `QA_MODE=false` membuat `/qa/*` 404; reset menggugurkan sesi lama dan tidak mengubah chaos; reset < 30 dtk; seed ulang < 120 dtk

## Fase 4: Admin dan refund (sulit 3)
- [ ] FR-R1 sampai FR-R3: `POST /bookings/{id}/refund-request` (alasan maks 500), persentase 100% (> 24 jam) / 50% (<= 24 jam) / `REFUND_NOT_ALLOWED` setelah segmen pertama berangkat; nominal = `total_amount` (termasuk biaya platform, **tanpa** biaya metode) x persentase, setengah ke atas; simpan `refund_amount` dan `refund_percent` (AC-10, AC-20)
- [ ] FR-R4 sampai FR-R6: `POST /admin/bookings/{id}/refund/approve` dan `/refund/reject` (alasan wajib saat tolak); setuju: `REFUNDED`, semua kursi semua segmen kembali tepat sekali, `payments` `refunded`; tolak: `TICKETED` dan kolom refund pesanan dikosongkan (AC-11)
- [ ] FR-R7: catat aksi admin di `audit_logs`
- [ ] FR-AD1, FR-AD2: `/admin/bookings` (filter status, cari PNR/email, paginasi `page_size` maks 100, terbaru) dan detail (kontak, penumpang, segmen dengan transit, pembayaran dengan metode dan biaya tambahan, riwayat, nominal refund)
- [ ] FR-AD3: pembatasan peran admin (403 API, pengalihan UI) (AC-12)
- [ ] Tes: batas 24 jam dan setelah berangkat, biaya metode tidak dikembalikan, kursi kembali sekali, otorisasi admin, konkurensi refund (FR-X5, AC-24)

## Fase 5: Akun dan akses guest (sulit 2)
- [ ] FR-A2: `POST /auth/register`, `/auth/login`, `/auth/logout`; email unik tidak peka huruf besar/kecil, password >= 8, `EMAIL_TAKEN` (409)
- [ ] FR-A5: sesi 8 jam diverifikasi dengan `clock.now()`, 401 setelahnya
- [ ] FR-A6: pembatasan laju login 5/menit per IP
- [ ] `GET/PATCH /me` (nama, bahasa, mata uang) dan FR-A3: `GET /me/bookings` dengan filter status dan paginasi, halaman `/account/bookings`
- [ ] FR-A1: `POST /bookings/lookup` (PNR + email, 10/menit per IP) memberi cookie `booking_access`, pesan generik bila salah; halaman `/manage` (AC-13)
- [ ] Halaman `/login`, `/register`
- [ ] FR-A7: dokumentasikan yang di luar cakupan (reset password, verifikasi email, kunci akun, klaim pesanan guest)
- [ ] Tes: IDOR (404), cookie akses, rate limit, sesi kedaluwarsa dengan jam dimajukan (AC-12)

## Fase 6: E-ticket (sulit 2)
- [ ] FR-T1 sampai FR-T4: `GET /bookings/{id}/ticket` dan halaman `/booking/[id]/ticket` untuk `TICKETED` dan `REFUND_REQUESTED`; semua segmen dengan lama transit, rincian harga, metode bayar, watermark "TEST ONLY", CSS print, paspor dimasking
- [ ] FR-T5: penanda "Sudah terbang" bila segmen pertama sudah berangkat (dari jadwal dan `clock.now()`)
- [ ] Tes e2e alur inti sampai e-ticket, termasuk itinerary transit dan metode bayar non-default (AC-5, AC-19)

## Fase 7: Konten, kondisi UI, mutu (sulit 1)
- [ ] FR-C1 sampai FR-C3: i18n ID/EN (cookie `locale` dan profil), format tanggal/angka, zona waktu bandara, 8 mata uang
- [ ] FR-C4: halaman `/help` (cara memakai, akun uji, tombol Bayar, metode bayar dan biaya)
- [ ] FR-U1 sampai FR-U7: halaman 404/500, skeleton loading, banner sesi habis dan kembali ke halaman semula, halaman hold habis dengan "Cari lagi", pesanan `TICKETED` read-only setelah Back, error ditautkan ke field (aria), pesan `INVALID_STATE` untuk dua tab
- [ ] `data-testid` stabil di semua elemen interaktif dan hasil penting (itinerary, segmen, lama transit, metode bayar, baris biaya, total)
- [ ] Aksesibilitas dasar WCAG 2.1 AA (label, fokus, kontras, keyboard), responsif dari lebar 360 px
- [ ] Lengkapi `openapi.yaml` (semua endpoint PRD 14.4 termasuk `/flights/quote` dan `/bookings/{id}/payment-options`) dan `GET /health`
- [ ] Header keamanan dasar, `npm audit`

## Fase 8: Bug sengaja dan materi pelatihan (sulit 1)
**Bug katalog (18)**: satu tugas per bug. Tiap bug: cabang kode bertanda `INTENTIONAL-BUG: <id>`, aktif hanya bila ID di `BUGS` (`isBugActive`), tes perilaku benar saat mati dan salah saat hidup, tanpa kebocoran ke UI/respons/log.
- [ ] `infant_gt_adult` (tingkat 1): validasi bayi <= dewasa dilewati, pesanan tetap bisa dibuat dan dilanjutkan
- [ ] `return_before_depart` (tingkat 1): tanggal pulang sebelum pergi diterima dan jeda 2 jam tidak diperiksa
- [ ] `sort_price_text` (tingkat 2): sortir harga sebagai teks
- [ ] `tz_wrong` (tingkat 2): jam tiba memakai zona waktu asal
- [ ] `jpy_rounding` (tingkat 2): pembulatan JPY meninggalkan desimal
- [ ] `seat_leak_cancel` (tingkat 2): kursi tidak kembali saat dibatalkan
- [ ] `double_pay` (tingkat 2): tanpa kunci baris saat bayar, klik ganda atau panggilan serentak membuat dua baris `payments`
- [ ] `layover_min_ignored` (tingkat 2): batas minimal transit 60 menit diabaikan
- [ ] `transit_fee_once` (tingkat 2): biaya layanan hanya sekali, bukan per segmen
- [ ] `platform_fee_min_ignored` (tingkat 2): minimum biaya platform USD 2,00 tidak diterapkan
- [ ] `surcharge_wrong_method` (tingkat 2): e-wallet dikenai tarif kartu (2,9%)
- [ ] `expired_payable` (tingkat 3): hold habis masih bisa dibayar (hanya terpicu lewat API setelah jam dimajukan, karena halaman pesanan menyapu hold)
- [ ] `refund_no_seat` (tingkat 3): refund disetujui tapi kursi tidak kembali
- [ ] `refund_includes_surcharge` (tingkat 3): nominal refund memasukkan biaya metode
- [ ] `idor_booking` (tingkat 3): pesanan orang lain dapat dibuka lewat `id`
- [ ] `race_oversell` (tingkat 3): pengurangan kursi baca-lalu-tulis, pesanan serentak untuk kursi terakhir sama-sama berhasil
- [ ] `race_pending_limit` (tingkat 3): batas 3 `PENDING` tanpa kunci, pesanan serentak melewati batas
- [ ] `race_seat_double_release` (tingkat 3): batal dan sapu hold serentak mengembalikan kursi dua kali

**Materi fasilitator** (folder `facilitator/`, tidak dibagikan ke penguji):
- [ ] `facilitator/bugs.md`: kunci jawaban 18 bug, langkah memicu, lokasi kode, tingkat, cara mengaktifkan lewat `BUGS`, catatan khusus (`expired_payable` hanya lewat API setelah majukan jam; bug race butuh permintaan paralel)
- [ ] `facilitator/rubrik.md`: penilaian (1/2/3 poin per bug, bug nyata di luar katalog 2 poin, kualitas laporan 0-2, bonus cakupan, laporan ganda dihitung sekali)
- [ ] `facilitator/skenario-lanjutan.md`: latihan tambahan (campuran bug, harga dinamis, chaos, konkurensi)
- [ ] Panduan penguji: rangkaian latihan L1-L14 (PRD 17.2) dan templat laporan bug (PRD 17.3)
  - [ ] L1 validasi pencarian, L2 filter dan sortir, L3 zona waktu, L4 harga dan mata uang, L5 pembatalan dan kursi, L6 klik ganda Bayar
  - [ ] L7 hold habis, L8 refund, L9 akses pesanan orang lain, L10 itinerary transit
  - [ ] L11 rincian biaya (layanan per segmen, biaya platform), L12 metode bayar dan refund dengan biaya metode
  - [ ] L13 konkurensi (kursi terakhir, batas `PENDING`, batal vs sapu hold), L14 campuran semua bug
- [ ] Putuskan cara menguji konkurensi di kelas (skrip bawaan, curl, atau k6) dan cara memisahkan `facilitator/` serta komentar penanda dari paket yang dibagikan (PRD 16)

## Penutup
- [ ] Jalankan seluruh AC-1 sampai AC-24 (PRD bagian 18) secara otomatis atau manual dan catat hasil
- [ ] Verifikasi: reset < 30 dtk, seed ulang < 120 dtk, pencarian (termasuk transit) p95 < 1 dtk, setiap bug katalog dapat dihidupkan, ditemukan, dan dimatikan, skenario FR-X1 sampai X8 lulus saat `BUGS` kosong
- [ ] Perbarui README dan dokumen yang berubah selama implementasi

## Keputusan terbuka (selesaikan sebelum Fondasi)
Hasil pemeriksaan silang dan laporan penulis dokumen. Tiap butir perlu keputusan, lalu PRD diperbarui dan dokumen turunan menyesuaikan. Usulan ditulis sebagai default.

- [ ] **Faktor hari harga tidak terjangkau.** Harga statis memakai `seed_base_date` sebagai acuan dan jendela seed 30 hari, jadi selisih hari hanya 0-29 dan faktor 0,90 dan 1,00 tidak pernah terpakai. Pilih: perpanjang jendela seed (mis. 90 hari, ~162.000 baris) atau sederhanakan tabel faktor. Dampak: PRD bagian 8 dan 10, DATABASE, SYSTEM_DESIGN, AC-15
- [ ] **`SEED_BASE_DATE` basi.** Validasi tanggal pergi >= hari ini membuat jendela tidak berguna bila nilainya sudah lewat. Usulan: `npm run dev` mengisi hari seed dijalankan saat database kosong, nilai manual hanya untuk seed yang harus identik. Dampak: PRD 14.5, LOCAL_DB
- [ ] **Alasan tolak refund.** FR-R6 mengosongkan semua kolom refund saat ditolak, jadi pembeli tidak melihat alasan. Usulan: simpan dan tampilkan alasan di pesanan, FR-R6 hanya mengosongkan nominal dan persentase. Dampak: PRD FR-R6 dan 14.3, API, DATABASE
- [ ] **`schedule_until` saat jam dimajukan** melewati jendela seed: tetap atau bergeser. Dampak: FR-S10, SYSTEM_DESIGN
- [ ] **Penempatan 18 tugas bug.** Saat ini semuanya di Fase 8. Pilih: tetap, atau kerjakan bersama fase fiturnya (mis. `double_pay` di Fase 1, `sort_price_text` di Fase 2)
- [ ] **Distribusi `BUGS` ke penguji** tanpa membocorkan isi `.env`, dan paket tanpa komentar penanda serta tanpa `facilitator/` (PRD 16)
- [ ] **Cara menguji konkurensi di kelas:** skrip bawaan, curl, atau k6 (PRD 16)
- [ ] **`guest_id` dan `session_epoch`:** nyatakan eksplisit di PRD 14.1 bahwa `guest_id` tidak ikut aturan epoch
- [ ] **Variabel database tes:** nyatakan di PRD 14.5 apakah tes memakai `DATABASE_URL` yang ditimpa ke `flight_sandbox_test`
- [ ] **Hasil pemeriksaan silang kedua:** masukkan temuan yang tersisa ke daftar ini setelah laporannya selesai

## Hasil pemeriksaan silang kedua (belum diperbaiki)
Temuan 32 hal: 5 tinggi, 15 sedang, 12 rendah. Belum ada dokumen yang diubah. Keputusan usulan ada di akhir bagian ini.

**Tinggi**
- [ ] Sapuan hold: DATABASE 5.2 dan narasi 5.4 mengikuti SYSTEM_DESIGN (`ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 500`), supaya tidak deadlock (FR-X8)
- [ ] Sapuan dijalankan di transaksi sendiri sebelum transaksi pembuatan pesanan: API 4.4 langkah 1 dan DATABASE 5.3 mengikuti SYSTEM_DESIGN 6.2
- [ ] `race_seat_double_release` tidak teramati karena CHECK `seats_left <= seats_total` (hasilnya 500): hapus CHECK itu, atau catat pemicu khusus di `facilitator/bugs.md`
- [ ] Faktor hari 0,90 dan 1,00 tidak terjangkau (jendela 30 hari, acuan statis): putuskan di PRD
- [ ] `SEED_BASE_DATE` basi setelah hari ke-30: putuskan di PRD 14.5

**Sedang**
- [ ] Alasan tolak refund hilang (FR-R6 vs `refund_decision_reason`): putuskan di PRD
- [ ] `booking_access` basi: 401 (ARCHITECTURE 5.1) vs 404 (SYSTEM_DESIGN 10.2, API 4.5). Putuskan di PRD 14.1 dan FR-A8
- [ ] `GET /payment-options` pada status non-PENDING: SYSTEM_DESIGN 7.1 dan API 4.7 berbeda. PRD FR-B10 menetapkan GET 200
- [ ] Penerbangan atau bandara tidak ada: 400 (SYSTEM_DESIGN) vs 404 (API). Usulan 404, hapus `unknown_outbound` dari daftar 400
- [ ] Kueri pencarian: jadikan SYSTEM_DESIGN 4.4 acuan, DATABASE 5.7 merujuk ke sana
- [ ] Hitung `PENDING` dan kunci advisory: DATABASE 5.3 mengikuti SYSTEM_DESIGN 6.2 (`lockKey('owner', 'user:<id>' atau 'guest:<gid>')`, tanpa predikat OR campuran)
- [ ] `guest_id` baru dibuat saat pesanan pertama, jadi FR-X6 dan AC-24 tidak sah tanpa cookie awal. Usulan: middleware menerbitkannya di kunjungan pertama
- [ ] Pemeriksaan `Origin` ada di ARCHITECTURE 5.1 dan SYSTEM_DESIGN 10.5 tapi tidak di PRD. Usulan: Origin kosong boleh, kode 403 `FORBIDDEN`, masukkan ke PRD 14 dan TODO
- [ ] Drift chaos: tegaskan bahwa `/flights/quote` memakai harga normal, dan tangani kasus total sama
- [ ] Baris biaya metode: PRD 8.9 diedit agar memakai `surcharge_amount` (SYSTEM_DESIGN 5.3 sah)
- [ ] `infant_gt_adult` jangan mematikan "minimal 1 dewasa" (hasilnya `seats=0` melanggar CHECK, 500)
- [ ] `jpy_rounding`: samakan efek bug di PRD dan SYSTEM_DESIGN 5.2 (saat ini 100x lebih besar, bukan desimal tersisa)
- [ ] `created_at` pesanan dan riwayat memakai `now()` database, sedangkan `hold_expires_at` memakai `clock.now()`: pakai `$now` atau dokumentasikan
- [ ] SYSTEM_DESIGN 1: "~10 request/detik" bertabrakan dengan batas pencarian 60/menit per IP

**Hitungan salah**
- [ ] API.md bagian 7 (PRICE_CHANGED): `round(253645 x 1,03) = 261254`, sedangkan rumus SYSTEM_DESIGN 6.3 memberi **261218**. Ubah angka di API (termasuk alur kirim ulang) atau ubah rumus drift, lalu catat di PRD FR-Q3

**Rendah**
- [x] SYSTEM_DESIGN 7.2: `INSERT payments` tanpa `paid_at` (NOT NULL tanpa default)
- [ ] Definisi "DB kosong" untuk seed otomatis berbeda: `flights` (SYSTEM_DESIGN), `airports` (DATABASE), "data referensi" (LOCAL_DB, PRD 19 #17)
- [x] `/health`: respons berbeda di API 4.17 dan ARCHITECTURE 12 / SYSTEM_DESIGN 13 (API disamakan: `{ "status": "ok" }` atau 503)
- [ ] Chaos: apakah bersyarat `QA_MODE` (API 1) atau tidak (ARCHITECTURE, SYSTEM_DESIGN), dan pengecualian `/health`
- [ ] `QA_MODE=true` di contoh `.env` (LOCAL_DB 3) vs "default mati" (PRD 15, AGENTS 7)
- [ ] `schedule_from/until`: PRD 19 #23 "dari data", SYSTEM_DESIGN 4.9 menghitung dari `seed_base_date` + 29
- [ ] `airlines` tanpa kolom negara, padahal SYSTEM_DESIGN 3 memilih maskapai menurut negara (hanya bisa di generator)
- [ ] Reset (`TRUNCATE`) serentak dengan transaksi berjalan bisa deadlock antar kunci tabel
- [ ] Retry tabrakan PNR harus mengulang seluruh transaksi (unique violation membatalkan transaksi)
- [x] TODO belum memuat tugas: cek `Origin`, `deadlock_retry`, pool >= 10, `lock_timeout`, pembantu invarian kursi (DATABASE 5.9), `/health` (ditambahkan di Fondasi; cek `Origin` menunggu keputusan di bagian Sedang)
- [ ] Ambiguitas kecil: paspor "tanggal tiba terakhir", mata uang `quoted_total` berbeda dari `currency`, `quote` mengembalikan `SOLD_OUT` di API tapi tidak di SYSTEM_DESIGN 6.1

**Keputusan yang perlu dari pemilik proyek (usulan default)**
- [ ] Jendela seed 90 hari (~162.000 baris, cek p95) dan `npm run dev` mengisi `SEED_BASE_DATE` dengan hari seed dijalankan
- [ ] Alasan tolak refund disimpan dan ditampilkan ke pembeli, FR-R6 hanya mengosongkan nominal dan persentase
- [ ] `guest_id` diterbitkan middleware di kunjungan pertama
- [ ] `Origin` kosong diizinkan untuk klien non-browser
