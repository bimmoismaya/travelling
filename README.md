# Flight Ticket Sandbox

Website penjualan tiket pesawat tiruan untuk **latihan testing tim QA**. Semua data penerbangan adalah data mock. Pembayaran hanya satu tombol yang melunasi pesanan, setelah memilih metode pembayaran simulasi. Tidak ada tiket, uang, atau data pelanggan asli.

> Situs latihan, bukan tiket asli.

## Status
Fase 0 sampai 8 selesai (hasil verifikasi: [docs/hasil-penutup.md](docs/hasil-penutup.md)). Daftar tugas: [TODO.md](TODO.md). Kebutuhan lengkap: [PRD.md](PRD.md) versi 4.

## Fitur
- Cari penerbangan: **langsung dan transit sampai 2 persinggahan**, one-way dan round-trip, filter (termasuk jumlah transit), sortir
- Buat pesanan: data penumpang, hold 15 menit, ringkasan harga lengkap (tarif, pajak, biaya layanan, **biaya platform**)
- **Pilih metode pembayaran lalu tekan satu tombol "Bayar sekarang"**: pesanan langsung lunas dan tiket terbit. Metode selain Saldo Platform dikenai biaya tambahan
- E-ticket halaman web dapat dicetak, berwatermark "TEST ONLY"
- Akun, riwayat pesanan, akses pesanan guest lewat PNR + email
- Batalkan pesanan, ajukan refund (100% atau 50% sesuai waktu, biaya metode tidak dikembalikan), admin menyetujui atau menolak
- Dua bahasa (ID, EN) dan delapan mata uang (kurs tetap)
- **Konkurensi yang benar**: kursi tidak terjual ganda, bayar ganda tidak membuat dua pembayaran, batal vs bayar serentak konsisten
- Alat QA: reset data, seed deterministik, chaos (latensi, error, harga berubah), majukan jam, 18 bug sengaja (termasuk bug race condition)
- `data-testid` stabil dan OpenAPI untuk pengujian UI dan API

## Dokumen
| Dokumen | Isi |
|---|---|
| [PRD.md](PRD.md) | Sumber kebenaran: kebutuhan, aturan bisnis, katalog bug, pelatihan, kriteria penerimaan, keputusan pemeriksaan silang |
| [TODO.md](TODO.md) | Checklist pengerjaan per fase |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Arsitektur dan alur |
| [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) | Desain sistem rinci: harga, transit, penguncian |
| [API.md](API.md) | Kontrak REST API |
| [DATABASE.md](DATABASE.md) | Skema PostgreSQL dan kueri kunci |
| [LOCAL_DB.md](LOCAL_DB.md) | Menjalankan database dan aplikasi lokal |
| [SECURITY.md](SECURITY.md) | Lingkup uji, pelaporan, aturan keamanan |
| [AGENTS.md](AGENTS.md) | Panduan untuk agen AI dan kontributor |

Jika ada pertentangan antar dokumen, PRD yang menang.

## Stack
Satu aplikasi **Next.js (App Router) + TypeScript + Tailwind** (UI dan API route handlers) dan **PostgreSQL 16**. Tanpa Redis, worker, email, atau layanan eksternal lain. Validasi Zod, driver `pg`, `next-intl`, tes Vitest dan Playwright.

## Mulai cepat
```bash
cp .env.example .env              # isi JWT_SECRET dan pastikan SEED_BASE_DATE terisi (YYYY-MM-DD)
docker compose up -d postgres
npm install
npm run dev                       # migrasi dan seed otomatis bila database kosong, http://localhost:3000
```
`npm run db:migrate` dan `npm run db:seed` tetap tersedia untuk dijalankan manual. Detail variabel lingkungan, reset, dan masalah umum ada di [LOCAL_DB.md](LOCAL_DB.md). Prasyarat: Docker, Node.js 20 LTS.

**Satu instance per orang.** Tiap penguji menjalankan database dan aplikasi sendiri. Reset dan pengaturan QA hanya memengaruhi instance sendiri.

## Akun uji
| Peran | Email | Password |
|---|---|---|
| User | `user@test.local` | `Test1234!` |
| Admin | `admin@test.local` | `Test1234!` |

Di luar cakupan akun (FR-A7): reset password, verifikasi email, kunci akun setelah gagal login, dan klaim pesanan guest ke akun. Pesanan guest dibuka lewat PNR + email di `/manage`.

## Rincian biaya
Semua dihitung di server dalam USD sen, lalu dikonversi ke mata uang pesanan dan dibulatkan sekali di total (PRD bagian 8).

| Komponen | Aturan |
|---|---|
| Tarif | `base_price` x faktor hari x faktor tipe penumpang, per penumpang per segmen, dibulatkan ke sen |
| Pajak | 10% dari subtotal tarif, sekali untuk seluruh pesanan |
| Biaya layanan | USD 3,00 per penumpang non-bayi per segmen (itinerary transit membayar lebih banyak) |
| **Biaya platform** | max(2,5% x (tarif + pajak + biaya layanan), USD 2,00), **satu kali per pesanan** |
| Biaya metode | Dihitung saat bayar dari total sebelum biaya metode (lihat tabel di bawah) |

Faktor hari: >= 60 hari 0,90; 30-59 hari 1,00; 14-29 hari 1,10; 7-13 hari 1,25; < 7 hari 1,50. Faktor tipe: dewasa 1,00; anak 0,75; bayi 0,10.

Harga bersifat statis secara default (acuan `SEED_BASE_DATE`), sehingga hasil uji deterministik. `DYNAMIC_PRICING=true` memakai jam sistem.

## Metode pembayaran
Semua metode simulasi. Tidak ada input kartu, 3DS, gateway, atau webhook. Saldo Platform tidak punya batas saldo.

| Metode | Kode | Biaya tambahan |
|---|---|---|
| Saldo Platform (utama) | `platform_balance` | tidak ada |
| Kartu | `card` | 2,9% |
| Transfer bank | `bank_transfer` | USD 1,00 tetap |
| E-wallet | `ewallet` | 1,5% |

Contoh: total sebelum biaya metode USD 200,00. Kartu: biaya USD 5,80, total bayar USD 205,80. E-wallet: biaya USD 3,00. Refund memakai total pesanan terkunci (termasuk biaya platform) dan **tidak** mengembalikan biaya metode.

## Alur pembayaran satu tombol
1. Cari penerbangan, pilih itinerary (langsung atau transit; round-trip: pergi, lalu pulang), lihat ringkasan harga.
2. Pesanan `PENDING` dibuat dan kursi semua segmen ditahan 15 menit.
3. Isi data semua penumpang dan kontak. Pilih metode pembayaran, total bayar berubah sesuai biaya metode.
4. Tombol **"Bayar sekarang"** aktif bila data lengkap dan hold belum habis. Tekan tombol.
5. Dalam satu transaksi pesanan menjadi `TICKETED`, satu catatan pembayaran `paid` dibuat, nomor tiket terbit.
6. E-ticket tampil. Menekan Bayar lagi pada pesanan yang sudah `TICKETED` (atau dua kali serentak) memberi hasil yang sama tanpa pembayaran kedua.

## Panduan penguji
1. Jalankan instance sendiri (lihat Mulai cepat). Pastikan `QA_MODE=true` untuk memakai alat QA.
2. Mulailah dengan alur normal untuk mengenali perilaku yang benar. Cari antar bandara hub (daftar di `db/seed/routes.json`) dalam jendela 30 hari dari `SEED_BASE_DATE`. Pasangan hub tanpa rute langsung dapat dijangkau lewat transit.
3. Kerjakan latihan L1 sampai L14 ([docs/latihan.md](docs/latihan.md), templat laporan bug ada di sana juga): validasi pencarian, sortir, zona waktu, harga dan mata uang, kursi, klik ganda, hold habis (majukan jam), refund, akses pesanan orang lain, itinerary transit, rincian biaya, metode bayar, konkurensi, lalu eksplorasi bebas.
4. Reset data kapan saja lewat panel `/admin/qa` atau `POST /api/v1/qa/reset`. Reset membuat sesi lama tidak valid (login lagi), mengembalikan offset jam ke 0, dan tidak mengubah pengaturan chaos.
5. Untuk uji konkurensi, kirim permintaan paralel ke API dalam jumlah wajar (puluhan). Batasan pengujian ada di [SECURITY.md](SECURITY.md).
6. Gunakan `data-testid` sebagai selector UI. Jangan mengandalkan teks atau CSS.
7. Tulis laporan bug dengan templat di [docs/latihan.md](docs/latihan.md).
8. Jangan menebak atau mencari daftar bug aktif. Panel hanya menampilkan jumlahnya.

## Panduan fasilitator
1. Pilih bug dari katalog (PRD bagian 11, 18 bug) dan isi `BUGS` di `.env`, misalnya `BUGS=double_pay,sort_price_text`. Restart aplikasi setelah mengubahnya.
2. Kunci jawaban, langkah memicu, rubrik penilaian, dan skenario lanjutan ada di folder `facilitator/` (`bugs.md`, `rubrik.md`, `skenario-lanjutan.md`), yang tidak boleh dibagikan ke penguji.
3. Nilai laporan memakai skema PRD bagian 17.4: poin sesuai tingkat bug (1/2/3), bug nyata di luar katalog 2 poin, kualitas laporan 0-2, laporan ganda dihitung sekali.
4. Mulai dengan `BUGS` kosong agar penguji mengenali perilaku benar, lalu aktifkan bug bertahap.
5. Perhatikan: penguji yang membuka `.env` atau membaca kode dapat mengetahui bug aktif. Untuk latihan yang dinilai gunakan paket tanpa komentar penanda dan tanpa `facilitator/` (pertanyaan terbuka PRD 16).

## Kontribusi
Baca [AGENTS.md](AGENTS.md). Kerjakan sesuai [TODO.md](TODO.md), rujuk FR-* dan AC-* di PRD, dan centang item yang selesai. Jangan menambah fitur di luar PRD tanpa konfirmasi.

## Lisensi
[MIT](LICENSE) © 2026 bimmoismaya.
