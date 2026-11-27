# AGENTS.md

Panduan untuk agen AI dan kontributor di repo ini. Sumber kebenaran produk: [PRD.md](PRD.md) (versi 4). Jika dokumen ini bertentangan dengan PRD, PRD yang menang. Daftar tugas ada di [TODO.md](TODO.md). Keputusan hasil pemeriksaan silang ada di PRD bagian 19.

## 1. Tentang proyek
Flight Ticket Sandbox: website penjualan tiket pesawat tiruan untuk **latihan testing tim QA**. Bukan produk komersial.

Keputusan yang tidak boleh diubah tanpa konfirmasi:
- Pembelian hanya lewat website.
- Pembayaran adalah **satu tombol "Bayar sekarang"** yang langsung melunasi pesanan, setelah pembeli memilih metode. Metode selain `platform_balance` dikenai biaya tambahan. Tidak ada kartu sungguhan, 3DS, gateway, atau webhook.
- Semua data penerbangan adalah mock (seed deterministik). Tidak ada integrasi supplier.
- **Satu instance per orang.** Tidak ada server bersama.
- Penerbangan transit sampai 2 persinggahan, biaya platform per transaksi, dan konkurensi yang benar adalah bagian produk.

## 2. Lingkup
Kerjakan hanya yang ada di PRD (bagian 4 "Termasuk"). **Jangan menambah fitur di luar PRD**, termasuk hal yang tampak wajar: email, Redis, cache di memori, login Google, reset password, multi-city, kalender harga, markup, laporan penjualan, enkripsi paspor, kode promo, ubah jadwal, transit terlewat (missed connection). Jika menurut Anda fitur di luar PRD diperlukan, tanyakan dulu.

Kerjakan sesuai [TODO.md](TODO.md), centang item yang selesai, dan rujuk ID kebutuhan (FR-*) dan kriteria penerimaan (AC-*) di PRD.

## 3. Stack
- Satu aplikasi **Next.js (App Router) + TypeScript + Tailwind**. UI dan API (route handlers) dalam satu proyek.
- **PostgreSQL 16**, satu-satunya layanan eksternal. Driver `pg`, migrasi SQL biasa di `db/migrations/*.sql`, seed di `db/seed`.
- Validasi dengan **Zod**. Auth email + password (argon2), sesi JWT di cookie `HttpOnly`.
- i18n `next-intl` dengan `localePrefix: 'never'` (URL tanpa prefix bahasa, bahasa di cookie `locale`). `openapi.yaml` di akar repo, dilayani di `/api/v1/openapi.json`.
- Tes: Vitest (unit/integrasi) dan Playwright (e2e). Database tes: `flight_sandbox_test`.
- Variabel lingkungan: `DATABASE_URL`, `JWT_SECRET`, `QA_MODE`, `SEED`, `SEED_BASE_DATE` (wajib, `YYYY-MM-DD`), `DYNAMIC_PRICING`, `BUGS`, `NEXT_PUBLIC_APP_URL`. Jangan menambah variabel baru tanpa konfirmasi.

## 4. Konvensi

**Uang, waktu, dan harga**
- Uang: integer satuan terkecil + kode mata uang. Jangan memakai float untuk uang.
- Waktu: `timestamptz` UTC. Tampilan memakai zona waktu bandara masing-masing.
- **Semua logika waktu memakai `clock.now()`** di aplikasi (jam sistem + `time_offset_minutes`), dilewatkan sebagai parameter ke SQL. **Jangan** memakai `now()` SQL untuk logika bisnis dan **jangan** membuat fungsi SQL `app_now()`. Verifikasi `exp` JWT juga memakai `clock.now()`.
- **Harga dihitung oleh satu fungsi** yang dipakai bersama oleh quote (`POST /flights/quote`), pembuatan pesanan, dan opsi pembayaran. Jangan menduplikasi rumus. Rumus (PRD bagian 8): tarif per penumpang per segmen dibulatkan ke sen; pajak 10% sekali untuk seluruh pesanan; biaya layanan USD 3 per penumpang non-bayi per segmen; biaya platform max(2,5%, 200 sen) sekali per pesanan; konversi dan pembulatan sekali di total; biaya metode dihitung dari `T0` saat bayar. Jangan menerima harga per penerbangan dari klien.
- Tanggal acuan harga: `qa_settings.seed_base_date` secara default, jam sistem bila `DYNAMIC_PRICING=true`.

**Data dan skema**
- Perubahan skema hanya lewat migrasi SQL baru. Jangan mengedit migrasi yang sudah dipakai.
- Kolom wajib sesuai PRD 14.3. Tidak ada kolom `version`, tidak ada `access_token_hash`, tidak ada `UNIQUE(booking_id)` pada `payments`, dan tidak ada CHECK database untuk aturan komposisi penumpang (aturan itu dijaga di aplikasi).
- Seed harus **deterministik**: input sama (`SEED`, `SEED_BASE_DATE`) menghasilkan data sama.
- Kode error dan status HTTP mengikuti tabel PRD 14.6. Format error `{ code, message, details, request_id }`. Pesanan milik orang lain dijawab 404, bukan 403.
- Status pesanan hanya berubah lewat satu service pesanan, dalam transaksi, dan selalu menulis `booking_status_history` (termasuk `actor_type`).
- Pelepasan hold kedaluwarsa dilakukan malas (awal pencarian, pembuatan pesanan, akses pesanan). `hold_expires_at <= sekarang` berarti kedaluwarsa. Tidak ada worker. Aksi pengubah pada pesanan `EXPIRED`: `HOLD_EXPIRED` (410). `GET`: 200.
- Tidak ada cache di memori proses. Pengecualian satu-satunya: pembatas laju.

**Pengujian-friendly**
- Pasang `data-testid` yang stabil pada semua elemen interaktif dan hasil penting (tombol, input, baris itinerary, segmen, lama transit, pilihan metode bayar, baris biaya, status pesanan, total harga). Jangan mengganti nama tanpa konfirmasi, karena tes QA bergantung padanya.
- Pesan UI dan error mengikuti bahasa pilihan pengguna.

**Aturan konkurensi (wajib untuk semua kode yang mengubah pesanan atau kursi)**
- Perubahan status pesanan: ambil kunci baris pesanan dengan `SELECT ... FOR UPDATE`, periksa status saat ini, lalu ubah. Tanpa optimistic lock.
- Pengurangan kursi atomik bersyarat: `UPDATE flights SET seats_left = seats_left - n WHERE id = $1 AND seats_left >= n`. Nol baris berubah berarti `SOLD_OUT`. Jangan membaca lalu menulis.
- Pesanan multi-segmen: **semua segmen berhasil atau tidak ada yang tertahan**, dalam satu transaksi. Ambil kunci dan lakukan pengurangan kursi **berurutan menurut id penerbangan** supaya tidak deadlock (FR-X8).
- Batas 3 `PENDING`: ambil kunci advisory per pengguna atau `guest_id` lewat satu fungsi pembantu `lockKey(scope, id)` = `hashtextextended(scope || ':' || id, 0)`, lalu hitung dan buat pesanan dalam transaksi yang sama.
- Pengembalian kursi (batal, kedaluwarsa, refund disetujui) hanya dari transisi status yang sah dan terjadi **tepat sekali** per segmen. Pengembalian dikaitkan dengan perubahan status yang menang atas kunci baris.
- Bayar: kunci baris pesanan, periksa `PENDING` dan hold, buat satu baris `payments`. Pesanan yang sudah `TICKETED` dijawab 200 dengan pembayaran yang ada.

**Fitur QA**
- Semua `/qa/*` dan panel `/admin/qa` hanya aktif bila `QA_MODE=true`. Selain itu 404 dan panel tidak dirender. Cek saat start dan di tiap endpoint. `QA_MODE=true` bersama `NODE_ENV=production` hanya mencetak peringatan.
- Reset menaikkan `session_epoch` dan menyetel offset jam ke 0. Reset tidak membangkitkan ulang data referensi dan tidak mengubah chaos. Seed membangkitkan ulang data referensi dan selalu didahului reset.
- Cookie dengan `session_epoch` lama: diperlakukan sebagai tidak ada pada endpoint publik, 401 pada endpoint yang butuh login.

**Bug sengaja**
- Bug hanya berasal dari katalog PRD bagian 11. **18 ID:** `infant_gt_adult`, `return_before_depart`, `sort_price_text`, `tz_wrong`, `jpy_rounding`, `seat_leak_cancel`, `double_pay`, `layover_min_ignored`, `transit_fee_once`, `platform_fee_min_ignored`, `surcharge_wrong_method`, `expired_payable`, `refund_no_seat`, `refund_includes_surcharge`, `idor_booking`, `race_oversell`, `race_pending_limit`, `race_seat_double_release`.
- Aktif hanya jika ID ada di `BUGS`, dibaca lewat `isBugActive(id)`. Default kosong.
- Tandai tepat di lokasi cabang kodenya dengan komentar `INTENTIONAL-BUG: <id>`. Satu cabang tunggal yang mudah dimatikan, tanpa efek samping bila bug mati.
- **Jangan membocorkan bug ke penguji:** jangan menaruh nama atau ID bug, nilai `BUGS`, atau petunjuk di UI, respons API, pesan error, header, komentar yang ikut ke klien, maupun log aplikasi. Panel QA dan `GET /qa/bugs` hanya menampilkan jumlah (`active_count`).
- Bug di luar katalog yang Anda temukan adalah bug nyata: perbaiki, jangan dibiarkan.
- Kunci jawaban ditulis di `facilitator/bugs.md`, bukan di kode umum atau dokumen yang dibagikan.
- Bug race (`double_pay`, `race_oversell`, `race_pending_limit`, `race_seat_double_release`) hanya menghapus pengaman yang bersangkutan (kunci, atau keatomikan) dan hanya saat aktif. Saat mati, perilaku harus benar di bawah permintaan serentak.

## 5. Pengujian
- Logika non-trivial wajib punya tes unit: fungsi harga lengkap (tarif, pajak sekali, biaya layanan per segmen, biaya platform termasuk minimum, konversi dan pembulatan JPY/IDR, baris "Pembulatan"), biaya metode bayar, state machine pesanan, aturan validasi penumpang, perhitungan refund (100%/50%/ditolak, biaya metode tidak dikembalikan), aturan transit (batas 60-480 menit, durasi total 36 jam, hub, bandara tidak berulang).
- Tes integrasi dengan PostgreSQL nyata (`flight_sandbox_test`): kursi atomik, hold habis, batas 3 `PENDING`, `session_epoch` setelah reset, pesanan multi-segmen all-or-nothing.
- **Tes konkurensi** untuk FR-X1 sampai FR-X8 (AC-21 sampai AC-24): permintaan paralel nyata ke database, memeriksa hasil akhir (kursi tidak negatif, satu baris `payments`, kursi kembali sekali, tidak ada deadlock).
- Tes e2e Playwright untuk alur inti: cari, pilih itinerary, isi penumpang, pilih metode, Bayar, e-ticket, refund, akses guest.
- Tes dijalankan dengan `BUGS` kosong. Tiap bug punya tes yang membuktikan perilaku benar saat bug mati dan perilaku salah saat bug hidup.
- Jalankan lint dan seluruh tes sebelum menandai tugas selesai. Kriteria selesai merujuk AC-1 sampai AC-24 di PRD bagian 18.

## 6. Hal yang perlu konfirmasi dulu
- Menambah dependensi besar atau layanan baru.
- Mengubah skema yang sudah ada atau keputusan di PRD bagian 14 dan 19.
- Mengubah `data-testid` yang sudah dipakai, atau menghapus data seed.
- Menambah, menghapus, atau mengubah bug di katalog.
- Menambah fitur atau perilaku yang tidak ada di PRD.
- Mengubah aturan harga, biaya platform, biaya metode, refund, hold, transit, atau batas pesanan.
- Mengubah kontrak API di luar PRD 14.4.

## 7. Larangan
- Jangan integrasi API supplier, gateway pembayaran, atau layanan email asli.
- Jangan menyimpan atau menampilkan data pribadi nyata. Paspor dimasking di tampilan dan API.
- Jangan commit `.env`, rahasia, atau `snapshots/`.
- Jangan mengaktifkan `QA_MODE` atau bug secara default.
- Jangan memakai penyambungan string dalam kueri SQL.

## 8. Dokumen terkait
[README.md](README.md), [PRD.md](PRD.md), [TODO.md](TODO.md), [SECURITY.md](SECURITY.md), [LOCAL_DB.md](LOCAL_DB.md), [DATABASE.md](DATABASE.md), [API.md](API.md), [ARCHITECTURE.md](ARCHITECTURE.md), [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
