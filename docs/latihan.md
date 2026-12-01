# Latihan QA

Panduan untuk penguji. Jalankan instance sendiri dengan `QA_MODE=true` (lihat README). Mulai dari alur normal supaya Anda tahu perilaku yang benar, baru kerjakan latihan. Jangan menebak atau mencari daftar bug: panel QA hanya menampilkan jumlah bug aktif.

Tujuan belajar: menurunkan kasus uji dari kebutuhan, menguji validasi (kelas ekuivalensi dan nilai batas), state machine pesanan, perhitungan berlapis, itinerary transit, konkurensi, otorisasi, API langsung, aksesibilitas dasar, dan menulis laporan bug yang dapat direproduksi.

Gunakan `data-testid` sebagai selector UI. Rujukan perilaku benar: halaman `/help`, `API.md`, dan `openapi.yaml` (`/api/v1/openapi.json`).

## Rangkaian latihan
| # | Latihan | Fokus | Petunjuk |
|---|---|---|---|
| L1 | Form pencarian: validasi dan nilai batas | Validasi | Komposisi penumpang (bayi, dewasa, total), asal = tujuan, tanggal lampau, dan tanggal pulang terhadap pergi |
| L2 | Filter dan sortir hasil | Fungsional, data | Urutan harga termurah, tercepat, paling pagi; filter transit, harga, maskapai, bagasi |
| L3 | Jadwal lintas zona waktu | Tampilan | Bandingkan jam berangkat dan tiba dengan zona bandara masing-masing |
| L4 | Perhitungan harga dan ganti mata uang | Perhitungan | Hitung manual rincian lalu bandingkan; coba semua mata uang, termasuk yang tanpa desimal |
| L5 | Pembatalan dan ketersediaan kursi | Status, data | Pantau kursi sebelum dan sesudah batal |
| L6 | Klik ganda Bayar dan panggilan API ganda | Konkurensi | Berapa pembayaran yang terbentuk? |
| L7 | Hold habis (majukan jam) lalu bayar | Waktu, status | Coba lewat UI dan lewat API langsung; bandingkan hasilnya |
| L8 | Alur refund | Status, perhitungan | Setuju dan tolak, batas 24 jam, setelah berangkat, kursi |
| L9 | Akses pesanan milik orang lain | Keamanan | Tanpa cookie akses, akun lain, id acak |
| L10 | Itinerary transit | Fungsional, batas | Lama transit, durasi total, hub, filter transit |
| L11 | Rincian biaya | Perhitungan | Biaya layanan per segmen dan biaya platform termasuk minimum |
| L12 | Metode pembayaran dan refund dengan biaya metode | Perhitungan | Biaya tiap metode; apa yang dikembalikan saat refund? |
| L13 | Konkurensi | Konkurensi | Kursi terakhir, batas 3 pesanan menunggu, batal bersamaan dengan hold habis |
| L14 | Campuran, bebas | Eksplorasi | Semua area |

Alat bantu: `POST /api/v1/qa/time/advance` (majukan jam), `/admin/qa` (reset, seed, chaos). Reset kapan saja; sesi lama menjadi tidak valid. Untuk uji paralel gunakan puluhan permintaan saja (lihat SECURITY.md).

## Templat laporan bug
- **Judul**: ringkas, menyebut gejala.
- **Area / FR**: mis. Harga (bagian 8), FR-B9.
- **Langkah reproduksi**: bernomor, dari kondisi awal (setelah reset).
- **Hasil yang diharapkan**: rujuk dokumen (PRD, API.md, `/help`).
- **Hasil aktual**.
- **Lingkungan**: browser dan versi, versi aplikasi, `QA_MODE`.
- **Bukti**: screenshot, log, atau respons API lengkap (termasuk `request_id`).
- **Tingkat keparahan**: kritis / mayor / minor / kosmetik.

Laporan ganda untuk bug yang sama dihitung sekali.
