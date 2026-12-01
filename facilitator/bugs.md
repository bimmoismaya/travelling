# Kunci jawaban bug sengaja (JANGAN dibagikan ke penguji)

Aktifkan dengan `BUGS=id1,id2` di `.env` lalu restart aplikasi. Kosong = perilaku benar. Setiap cabang kode ditandai `INTENTIONAL-BUG: <id>` (cari dengan `grep -rn "INTENTIONAL-BUG" src`). Bukti otomatis per bug: `tests/bugs.test.ts` (benar saat mati, salah saat hidup).

Tingkat: 1 mudah (1 poin), 2 sedang (2 poin), 3 sulit (3 poin).

| ID | Tk | Lokasi | Cara memicu | Perilaku salah |
|---|---|---|---|---|
| `infant_gt_adult` | 1 | `src/lib/domain/passengers.ts` `validateComposition` | Cari atau pesan 1 dewasa + 2 bayi (UI atau `POST /flights/quote`) | Diterima; benar: `VALIDATION_FAILED` `infant_exceeds_adult` |
| `return_before_depart` | 1 | `src/lib/domain/itinerary.ts` (aturan jeda 2 jam), `src/lib/domain/search.ts` (batas awal pulang dan tanggal) | Round-trip: pilih penerbangan pulang yang berangkat < 2 jam setelah tiba, atau tanggal pulang sebelum pergi | Diterima dan daftar pulang memuat penerbangan sebelum tiba |
| `sort_price_text` | 2 | `src/lib/domain/search.ts` pembanding sortir | Urutkan `cheapest` pada hasil dengan harga beda jumlah digit | Urut sebagai teks ("1000" sebelum "200") |
| `tz_wrong` | 2 | `src/lib/domain/search.ts` objek `destination.tz` | Cari rute lintas zona waktu, bandingkan jam tiba | Jam tiba tampil di zona bandara asal (hanya hasil pencarian) |
| `jpy_rounding` | 2 | `src/lib/domain/pricing.ts` `convert` | Mata uang JPY, harga yang menghasilkan setengah yen (mis. USD 1,01 = ¥151,5) | Dibulatkan ke bawah (dipotong), benar: setengah ke atas. Terlihat sebagai total JPY lebih kecil satu atau beberapa yen dan baris "Pembulatan" ganjil |
| `seat_leak_cancel` | 2 | `src/lib/domain/bookings.ts` `cancelBooking` | Pesan lalu batalkan `PENDING`; periksa kursi (hasil pencarian atau `seats_left`) | Kursi tidak kembali |
| `double_pay` | 2 | `src/lib/domain/bookings.ts` `pay` dan `locked` | Dua `POST /pay` serentak pada pesanan yang sama (klik ganda atau skrip paralel) | Dua baris `payments` (benar: satu, dua respons 200 sama). Butuh permintaan paralel |
| `layover_min_ignored` | 2 | `src/lib/domain/itinerary.ts`, `src/lib/domain/search.ts` `layoverMin()` | Cari rute transit; cari transit 20-50 menit, atau kuote dua id penerbangan dengan jeda < 60 menit | Itinerary dengan transit < 60 menit muncul dan bisa dipesan |
| `transit_fee_once` | 2 | `src/lib/domain/pricing.ts` `computeQuote` | Pesan itinerary dengan 2-3 segmen | Biaya layanan dikali 1 segmen (benar: USD 3 x penumpang non-bayi x segmen) |
| `platform_fee_min_ignored` | 2 | `src/lib/domain/pricing.ts` `computeQuote` | Pesanan sangat murah sehingga 2,5% < USD 2,00 | Biaya platform di bawah USD 2,00 (benar: minimum USD 2,00) |
| `surcharge_wrong_method` | 2 | `src/lib/domain/pricing.ts` `methodSurchargeUsd` | Pilih e-wallet di halaman pesanan atau `payment-options` | Biaya e-wallet 2,9% (benar: 1,5%) |
| `expired_payable` | 3 | `src/lib/domain/bookings.ts` `pay` | `POST /qa/time/advance {"minutes":16}` lalu `POST /bookings/{id}/pay` langsung lewat API | Berhasil `TICKETED` (benar: `HOLD_EXPIRED` 410). **Hanya lewat API**: membuka halaman pesanan menyapu hold lebih dulu |
| `refund_no_seat` | 3 | `src/lib/domain/bookings.ts` `decideRefund` | Ajukan refund, admin setujui; periksa `seats_left` semua segmen | Kursi tidak kembali |
| `refund_includes_surcharge` | 3 | `src/lib/domain/bookings.ts` `requestRefund` | Bayar dengan `card`, ajukan refund | Nominal refund = total bayar (termasuk biaya kartu); benar: total pesanan |
| `idor_booking` | 3 | `src/lib/domain/bookings.ts` `getBooking` | `GET /bookings/{id}` dengan id pesanan orang lain tanpa cookie akses | 200 dengan data (benar: 404). Id yang tidak ada tetap 404 |
| `race_oversell` | 3 | `src/lib/domain/bookings.ts` `holdSeats` | Dua `POST /bookings` serentak untuk kursi terakhir (set `seats_left=1` lewat SQL) | Keduanya 201, `seats_left` tidak 0 atau pesanan melebihi kursi. Butuh paralel |
| `race_pending_limit` | 3 | `src/lib/domain/bookings.ts` `createBooking` | Empat `POST /bookings` serentak oleh guest/user yang sama | Lebih dari 3 `PENDING` (benar: maksimal 3). Butuh paralel |
| `race_seat_double_release` | 3 | `src/lib/domain/bookings.ts` `sweepHolds` | Batal pesanan bertepatan dengan sapu hold (dua permintaan hampir serentak setelah hold habis) | Kursi kembali dua kali, `seats_left` melebihi yang semestinya. Butuh pengaturan waktu; sulit lewat UI |

## Catatan khusus
- **`expired_payable`**: hanya terpicu lewat API setelah jam dimajukan. Halaman pesanan dan pencarian menyapu hold, jadi lewat UI penguji tidak bisa memicunya.
- **Bug race** (`double_pay`, `race_oversell`, `race_pending_limit`, `race_seat_double_release`): hanya menghapus pengaman yang bersangkutan dan menambah jeda kecil di cabang bug agar terjadinya konsisten. Saat bug mati, perilaku benar di bawah permintaan serentak (tes FR-X1 sampai FR-X8 lulus dengan `BUGS` kosong).
- **`race_seat_double_release`**: pelanggaran ke atas dibatasi CHECK `seats_left <= seats_total`. Bug baru terlihat bila ada kursi lain yang masih terjual pada penerbangan itu, atau berupa error 500 saat kursi sudah penuh.
- **`tz_wrong`** hanya di respons pencarian; e-ticket memakai zona benar.
- **`jpy_rounding`**: cabang bug hanya berlaku untuk mata uang tanpa satuan desimal (`minor_units = 0`). Pada IDR hasil konversi selalu bulat, jadi praktis hanya JPY yang terpengaruh.
- Panel QA dan `GET /qa/bugs` hanya menampilkan jumlah bug aktif. Jangan membagikan isi `.env` atau berkas ini.
