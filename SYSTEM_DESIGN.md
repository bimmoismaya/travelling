# SYSTEM_DESIGN.md

Desain sistem rinci Flight Ticket Sandbox. Melanjutkan [ARCHITECTURE.md](ARCHITECTURE.md). Sumber kebutuhan: [PRD.md](PRD.md) versi 4. Skema tabel: [DATABASE.md](DATABASE.md). Kontrak endpoint: [API.md](API.md). Bagian 16 mencatat asumsi di titik yang PRD belum menentukan dan memetakan keputusan PRD bagian 19 ke dokumen ini.

## 1. Asumsi kapasitas dan batas

| Item | Nilai |
|---|---|
| Pengguna | 1 orang per instance (satu penguji) |
| Beban | satu penguji; otomasi tes berupa puluhan permintaan paralel, pencarian dominan. Pembatas laju pencarian 60/menit per IP berlaku untuk klien HTTP, tes domain memanggil fungsi langsung |
| Data referensi | ~300 bandara, ~28 hub, ~40 maskapai, ~54.000 baris penerbangan (30 hari), 8 kurs |
| Data transaksi | ratusan sampai beberapa ribu pesanan |
| Pool koneksi | minimal 10 koneksi `pg` (tes konkurensi memerlukan koneksi paralel sungguhan) |
| Target | pencarian termasuk transit p95 < 1 dtk, halaman LCP < 2,5 dtk di lokal, reset < 30 dtk, seed ulang < 120 dtk |

Satu proses aplikasi dan satu PostgreSQL cukup. Tidak ada cache, replika, atau antrean. Himpunan kandidat pencarian kecil (bagian 4), sehingga harga, filter, dan sortir dikerjakan di aplikasi, sedangkan perangkaian itinerary dikerjakan di SQL.

## 2. Jam sistem dan konfigurasi

- `clock.now()` = `Date.now()` + `qa_settings.time_offset_minutes`. Dibaca sekali per request dari database, bersama `session_epoch`, `latency_ms`, `error_rate`, `price_drift_pct`, dan `seed_base_date` (satu kueri `SELECT * FROM qa_settings WHERE id = 1`). Seluruh request memakai nilai yang sama.
- Semua perbandingan waktu (hold, kedaluwarsa, "sudah terbang", batas refund 24 jam, "hari ini" saat validasi, `exp` JWT) memakai `clock.now()` di aplikasi. Waktu **dilewatkan sebagai parameter** ke SQL (`$n`). Kueri bisnis tidak memakai `now()` dan tidak ada fungsi SQL `app_now()`. `created_at` dan `updated_at` memakai `now()` basis data karena hanya penanda audit.
- Offset hanya bisa maju. Reset mengembalikannya ke 0.
- Konfigurasi dari lingkungan divalidasi Zod saat start. Gagal valid (mis. `JWT_SECRET` kosong, `SEED_BASE_DATE` bukan `YYYY-MM-DD`, id `BUGS` tidak dikenal) membuat proses berhenti dengan pesan yang menyebut variabelnya, tanpa mencetak nilai rahasia.
- **Tanggal seed:** `SEED_BASE_DATE` wajib diisi. Saat seed berjalan nilainya disimpan di `qa_settings.seed_base_date`. Setelah itu nilai di database yang berlaku untuk harga statis dan jendela jadwal, sehingga menjalankan ulang aplikasi pada hari lain tidak mengubah harga. Variabel lingkungan hanya dibaca ketika seed dijalankan.
- **Start otomatis:** `npm run dev` menjalankan migrasi dan, bila tabel `flights` kosong, menjalankan seed dengan `SEED` dan `SEED_BASE_DATE` dari lingkungan.

## 3. Seed dan jaringan rute

Tujuan: data realistis, deterministik, dan dapat dipandu (penguji tahu rute mana yang ada). Angka mengikuti PRD bagian 10. Tabel `airlines` tidak punya kolom negara: pemilihan maskapai menurut negara bandara hanya terjadi di generator seed (`db/seed`), tidak dapat dilakukan di kueri.

**Sumber data** (`db/seed`): `airports.json` (~300), `airlines.json` (~40), `routes.json` (~150 pasangan, format `{ "a": "CGK", "b": "SIN" }`), `fx.json` (8 mata uang), `generate.ts`.

**Hub dan rute:** sekitar 28 bandara bertanda `is_hub` (contoh: CGK, DPS, SUB, KNO, UPG, SIN, KUL, BKK, HKG, NRT, ICN, PEK, PVG, TPE, MNL, SYD, MEL, DEL, BOM, DXB, DOH, IST, LHR, CDG, FRA, AMS, JFK, LAX). Semua pasangan di `routes.json` adalah antar hub dan berlaku dua arah. Bandara non-hub tampil di autocomplete tetapi tidak punya penerbangan, sehingga pencarian dari atau ke sana memberi keadaan kosong (FR-S8, FR-S10). Pasangan hub tanpa rute langsung tetap dapat dijangkau lewat 1 atau 2 transit (bagian 4). Halaman `/help` mencantumkan contoh rute yang ada.

**Pembangkit penerbangan** untuk tiap arah tiap rute tiap hari dalam jendela 30 hari (`seed_base_date` sampai `seed_base_date + 29`):
- Jumlah penerbangan per hari 1-3, dari fungsi hash dari (`SEED`, rute, arah, tanggal). Tanpa angka acak runtime, jadi seed dan tanggal acuan sama menghasilkan data identik.
- Maskapai dipilih deterministik dari maskapai yang terkait dengan negara asal atau tujuan. Nomor penerbangan = kode maskapai + angka turunan hash. Kombinasi (`airline`, `flight_no`, `depart_at`, `cabin`) unik.
- Jam berangkat tersebar sepanjang hari menurut hash (zona waktu bandara asal), dikonversi ke UTC dengan zona IANA. Jam tiba = berangkat + durasi.
- Durasi = jarak lingkaran besar (km) / 800 km/jam + 30 menit.
- Tiga baris kabin per penerbangan:

| Kabin | `base_price` (sen USD) | `seats_total` | `baggage_kg` |
|---|---|---|---|
| economy | 4000 + 8 x jarak_km | 150 | 20 (sebagian maskapai 0) |
| premium | 1,6 x harga economy | 30 | 30 |
| business | 2,8 x harga economy | 20 | 40 |

`seats_left` awal = `seats_total`. Faktor hari-sebelum-berangkat tidak disimpan, dihitung di aplikasi (bagian 5).

**Pemuatan:** insert massal berkelompok dalam satu transaksi. Seed memakai reset terlebih dulu (bagian 11.4).

**Pengguna seed:** `user@test.local` dan `admin@test.local` (password `Test1234!`), `users.is_seed = true`, id deterministik.

**Konsekuensi jendela dan faktor hari:** karena harga statis memakai `seed_base_date` sebagai acuan dan penerbangan hanya 0-29 hari setelahnya, faktor hari yang terpakai praktis hanya 1,50 (< 7 hari), 1,25 (7-13), dan 1,10 (14-29). Tingkat >= 60 dan 30-59 hari tidak tercapai dengan jendela ini (lihat bagian 16).

## 4. Pencarian

### 4.1 Istilah
- **Penerbangan langsung (direct)** = satu baris `flights`. **Itinerary** = rangkaian 1 sampai 3 penerbangan langsung berurutan satu arah (0, 1, atau 2 transit).
- Pencarian memproses **satu arah per panggilan**. Round-trip dilayani dua panggilan: arah pergi, lalu arah pulang setelah itinerary pergi dipilih.

### 4.2 Masukan dan validasi
Body: asal, tujuan, tanggal, jumlah dewasa/anak/bayi, kabin, mata uang, filter, sortir. Untuk arah pulang, klien menambahkan `leg: "return"` dan `outbound_itinerary` (daftar id penerbangan pergi). Server memuat penerbangan itu dan menurunkan waktu tiba segmen terakhir sendiri, tidak mempercayai waktu dari klien. Bentuk pasti di [API.md](API.md).

Validasi (FR-S3), semua di server:
- IATA asal dan tujuan ada, dan berbeda.
- Tanggal pergi >= "hari ini" menurut zona waktu bandara asal pada `clock.now()`. Tanggal pulang >= tanggal pergi.
- Minimal 1 dewasa, bayi <= dewasa, total (dewasa + anak + bayi) 1-9.
- Kabin salah satu dari `economy`, `premium`, `business`. Mata uang termasuk 8 yang didukung.

Pelanggaran memberi `VALIDATION_FAILED` dengan `details.field`. Bug `infant_gt_adult` menonaktifkan cek bayi <= dewasa dan minimal 1 dewasa pada validasi pencarian **dan** pesanan. Bug `return_before_depart` menonaktifkan cek tanggal pulang >= tanggal pergi **dan** aturan jeda 2 jam, sehingga daftar pulang menampilkan penerbangan yang berangkat sebelum itinerary pergi tiba.

### 4.3 Aturan itinerary transit (FR-S12)
1. Persinggahan hanya di bandara hub (`airports.is_hub`).
2. Persinggahan di bandara yang sama: segmen berikutnya berangkat dari bandara tempat segmen sebelumnya tiba.
3. Lama transit (`depart_at` berikutnya dikurangi `arrive_at` sebelumnya, dalam UTC) **60 sampai 480 menit, batas termasuk**.
4. Kabin sama di semua segmen.
5. Bandara tidak boleh berulang dalam satu itinerary (asal, persinggahan, tujuan semuanya berbeda).
6. Durasi total (berangkat segmen pertama sampai tiba segmen terakhir) maksimal 36 jam.
7. Itinerary dihitung saat pencarian dari penerbangan langsung, tidak disimpan. Id itinerary = id penerbangan berurutan, dipisah `:`.
8. Tiap segmen harus punya `seats_left >= dewasa + anak` (FR-S9, bayi tidak memakai kursi) dan belum berangkat (`depart_at > clock.now()`).
9. Keberangkatan segmen pertama jatuh pada tanggal yang diminta (hari lokal bandara asal). Segmen berikutnya boleh jatuh pada hari berikutnya.

### 4.4 Kueri perangkaian
Parameter: `$1` id bandara asal, `$2` id bandara tujuan, `$3` kabin, `$4` awal hari lokal (UTC), `$5` awal hari berikutnya (UTC), `$6` `clock.now()`, `$7` kursi dibutuhkan (dewasa + anak), `$8` batas awal keberangkatan untuk arah pulang (null untuk arah pergi).

**Langsung:**
```sql
SELECT f1.id AS f1
FROM flights f1
WHERE f1.origin_id = $1 AND f1.destination_id = $2 AND f1.cabin = $3
  AND f1.depart_at >= $4 AND f1.depart_at < $5
  AND f1.depart_at > $6 AND f1.seats_left >= $7
  AND ($8::timestamptz IS NULL OR f1.depart_at >= $8);
```

**Satu transit:**
```sql
SELECT f1.id AS f1, f2.id AS f2
FROM flights f1
JOIN airports h1 ON h1.id = f1.destination_id AND h1.is_hub
JOIN flights f2 ON f2.origin_id = f1.destination_id
               AND f2.destination_id = $2 AND f2.cabin = $3
               AND f2.depart_at >= f1.arrive_at + interval '60 minutes'
               AND f2.depart_at <= f1.arrive_at + interval '480 minutes'
               AND f2.seats_left >= $7
WHERE f1.origin_id = $1 AND f1.cabin = $3
  AND f1.destination_id <> $2                       -- bukan itinerary langsung
  AND f1.depart_at >= $4 AND f1.depart_at < $5
  AND f1.depart_at > $6 AND f1.seats_left >= $7
  AND ($8::timestamptz IS NULL OR f1.depart_at >= $8)
  AND f2.arrive_at - f1.depart_at <= interval '36 hours'
ORDER BY f2.arrive_at - f1.depart_at, f1.id, f2.id
LIMIT 2000;
```

**Dua transit:**
```sql
SELECT f1.id AS f1, f2.id AS f2, f3.id AS f3
FROM flights f1
JOIN airports h1 ON h1.id = f1.destination_id AND h1.is_hub
JOIN flights f2 ON f2.origin_id = f1.destination_id AND f2.cabin = $3
               AND f2.depart_at >= f1.arrive_at + interval '60 minutes'
               AND f2.depart_at <= f1.arrive_at + interval '480 minutes'
               AND f2.seats_left >= $7
JOIN airports h2 ON h2.id = f2.destination_id AND h2.is_hub
JOIN flights f3 ON f3.origin_id = f2.destination_id
               AND f3.destination_id = $2 AND f3.cabin = $3
               AND f3.depart_at >= f2.arrive_at + interval '60 minutes'
               AND f3.depart_at <= f2.arrive_at + interval '480 minutes'
               AND f3.seats_left >= $7
WHERE f1.origin_id = $1 AND f1.cabin = $3
  AND f1.destination_id <> $2                       -- H1 bukan tujuan
  AND f2.destination_id <> $1                       -- H2 bukan asal
  AND f1.depart_at >= $4 AND f1.depart_at < $5
  AND f1.depart_at > $6 AND f1.seats_left >= $7
  AND ($8::timestamptz IS NULL OR f1.depart_at >= $8)
  AND f3.arrive_at - f1.depart_at <= interval '36 hours'
ORDER BY f3.arrive_at - f1.depart_at, f1.id, f2.id, f3.id
LIMIT 3000;
```

Keterangan bandara tidak berulang: asal tidak sama dengan H1 dan H2 tidak sama dengan tujuan secara otomatis karena satu baris `flights` tidak memiliki asal sama dengan tujuan (`CHECK`), H1 tidak sama dengan H2 juga otomatis karena `f2` berangkat dari H1. Dua syarat lain (H1 bukan tujuan, H2 bukan asal) ditulis eksplisit di atas.

Bug `layover_min_ignored` mengganti batas bawah `interval '60 minutes'` menjadi `interval '0 minutes'` pada ketiga kueri (cabang `INTENTIONAL-BUG`, satu fungsi pembangun kueri yang menerima batas bawah).

**Batas kandidat (shortcut):** `LIMIT 2000` dan `LIMIT 3000` melindungi waktu respons. Urutannya menurut durasi total, jadi pada rute yang sangat ramai itinerary yang lambat dapat terpotong sebelum pengurutan harga. Dengan data seed saat ini jumlah kandidat jauh di bawah batas, dan batas dipasang sebagai pengaman. Bila perlu, naikkan atau urutkan menurut perkiraan harga. Itinerary langsung tidak pernah dipotong dan tidak bersaing dengan batas itu (FR-S13).

### 4.5 Perkiraan biaya dan indeks
Dari satu bandara hub keluar sekitar 10-20 rute, tiap rute 1-3 penerbangan per hari. Kandidat `f1` dalam satu hari: sekitar 20-40 baris. Untuk tiap `f1`, kandidat `f2` dalam jendela 7 jam: sekitar 10-15 baris. Untuk dua transit, `f3` dicari lewat indeks dengan tujuan tetap. Total gabungan ratusan sampai beberapa ribu pasangan, jauh di bawah target 1 dtk pada ~54.000 baris.

Indeks yang diperlukan:
- `flights (origin_id, destination_id, cabin, depart_at)` melayani kueri langsung, `f2` pada satu transit, dan `f3` pada dua transit (tujuan tetap).
- `flights (origin_id, cabin, depart_at)` melayani `f1` (semua tujuan dari asal pada satu hari) dan `f2` pada dua transit (tujuan bervariasi). Bila belum ada di DATABASE.md, tambahkan.
- `airports (is_hub)` kecil, tidak perlu indeks khusus.

Cek rencana kueri dengan `EXPLAIN ANALYZE` pada seed penuh sebelum rilis, termasuk pasangan hub terjauh yang memaksa dua transit.

### 4.6 Perakitan hasil
Aplikasi mengambil himpunan id dari ketiga kueri, memuat baris penerbangan dan maskapai dalam satu kueri (`WHERE id = ANY(...)`), lalu untuk tiap itinerary menghitung:
- tiap segmen: maskapai, nomor, asal, tujuan, waktu berangkat dan tiba (ISO UTC) beserta zona IANA masing-masing bandara,
- lama transit per persinggahan dan bandaranya, jumlah transit, durasi total,
- bagasi = nilai terkecil antar segmen, sisa kursi = nilai terkecil antar segmen (tampil bila <= 5),
- **harga mulai dari** = (subtotal tarif + pajak + biaya layanan) untuk itinerary itu saja (bagian 5), dikonversi ke mata uang pilihan. Belum termasuk biaya platform dan biaya metode bayar.

Lalu filter, sortir, batasi 100 (FR-S13).

### 4.7 Filter dan sortir
Dilakukan di aplikasi pada himpunan kandidat.
- Filter: jumlah transit maksimum (0, 1, 2), harga maksimum (dibandingkan pada harga mulai dari dalam mata uang pilihan), maskapai (cocok bila **salah satu** segmen memakai maskapai itu), rentang jam berangkat pertama (jam lokal bandara asal), bagasi termasuk (`bagasi minimum > 0`).
- Sortir: `cheapest` (harga mulai dari naik), `fastest` (durasi total naik), `earliest` (`depart_at` segmen pertama naik).
- Tie-break stabil untuk semua mode: nilai kunci utama, lalu harga, lalu `depart_at` segmen pertama, lalu id segmen pertama. Perbandingan harga memakai angka (integer), bukan teks. Bug `sort_price_text` mengubah pembanding harga menjadi teks.
- Setelah sortir, ambil 100 pertama. Itinerary langsung tidak disingkirkan oleh itinerary transit selama filter transit mengizinkannya, urutan ditentukan oleh sortir (FR-S13).

### 4.8 Round-trip
- Langkah 1: hasil arah pergi seperti biasa. Pengguna memilih satu itinerary.
- Langkah 2: pencarian arah sebaliknya pada tanggal pulang dengan `$8` = waktu tiba segmen terakhir itinerary pergi + 2 jam (UTC, FR-S5). Tiap itinerary pulang boleh langsung atau transit.
- Total gabungan dihitung sekali oleh fungsi harga pada seluruh segmen kedua arah (bagian 5), bukan dengan menjumlahkan dua total.

### 4.9 Keadaan kosong dan di luar jendela
- Hasil 0 pada tanggal dalam jendela: respons `items: []`, UI menampilkan pesan FR-S8.
- Respons selalu menyertakan `schedule_from` (= `seed_base_date`) dan `schedule_until` (= `seed_base_date + 29` hari). Tanggal di luar rentang itu (sebelum `schedule_from` tetapi >= hari ini, atau setelah `schedule_until`) membuat UI menampilkan "Jadwal tersedia dari `<schedule_from>` sampai `<schedule_until>`" (FR-S10). Nilainya berasal dari `qa_settings`, tanpa cache.
- Rute tanpa jadwal (mis. bandara non-hub) memberi pesan kosong biasa.

### 4.10 Sapuan hold
Pencarian memulai dengan sapuan hold kedaluwarsa (bagian 8.7) agar sisa kursi akurat. Sapuan memakai indeks parsial `bookings (hold_expires_at) WHERE status = 'PENDING'`.

## 5. Harga dan uang

Satu fungsi murni `computeQuote` di `lib/domain/pricing`, aritmetika integer (BigInt untuk konversi). Fungsi yang sama dipakai oleh: harga mulai dari di hasil pencarian, `POST /flights/quote`, `POST /bookings`, `GET /bookings/{id}/payment-options`, dan `POST /bookings/{id}/pay`. Tidak ada jalur perhitungan lain.

### 5.1 Masukan dan tanggal acuan
Masukan: daftar segmen (baris `flights` dengan `base_price`, `depart_at`, zona bandara asal), jumlah dewasa/anak/bayi, mata uang, tanggal acuan harga, parameter drift chaos (0 bila mati).

Tanggal acuan harga:
- Default (`DYNAMIC_PRICING=false`): `qa_settings.seed_base_date`. Harga deterministik dan tidak berubah antar hari atau saat jam dimajukan.
- `DYNAMIC_PRICING=true`: tanggal dari `clock.now()` (termasuk offset QA).

### 5.2 Langkah perhitungan (USD sen, integer)

1. **Tarif per penumpang per segmen**
   ```
   fare = floor( (base_price * dayBp * typeBp + 50_000_000) / 100_000_000 )   // setengah ke atas, per sen
   ```
   `dayBp` = faktor hari dalam basis poin dari 10.000: selisih hari (tanggal keberangkatan segmen menurut zona bandara asal dikurangi tanggal acuan) >= 60: 9000; 30-59: 10000; 14-29: 11000; 7-13: 12500; < 7: 15000. `typeBp`: dewasa 10000, anak 7500, bayi 1000. Drift chaos tidak mengubah rumus ini: ia hanya mengalikan total akhir saat pembuatan pesanan (bagian 6.3).
2. **Subtotal tarif** = jumlah `fare` untuk semua penumpang pada semua segmen.
3. **Pajak** = `floor((subtotal * 10 + 50) / 100)`, dihitung **satu kali** dari subtotal seluruh pesanan, bukan per segmen.
4. **Biaya layanan** = `300 * (dewasa + anak) * jumlah_segmen`. Bayi tidak dikenai biaya layanan. Itinerary transit membayar lebih banyak karena segmennya lebih banyak. Bug `transit_fee_once` memakai jumlah segmen = 1.
5. **Basis platform** `B` = subtotal + pajak + biaya layanan.
6. **Biaya platform** = `max( floor((B * 25 + 500) / 1000), 200 )`, satu kali per pesanan (transaksi), tidak bergantung jumlah penumpang atau segmen. Bug `platform_fee_min_ignored` melewatkan `max(..., 200)`.
7. **`T0`** (total USD sen) = `B` + biaya platform.
8. **Konversi** ke mata uang pesanan, satu kali di total:
   ```
   minor = round_half_up( usd_cents * rate * 10^dec / 100 )
         = floor( (2 * usd_cents * rate_int * 10^dec + 100 * 10^8) / (2 * 100 * 10^8) )
   ```
   dengan `rate_int = rate * 10^8` (integer, `numeric(18,8)`). Desimal satuan terkecil `dec`: IDR 0, JPY 0, lainnya 2 (`fx_rates.minor_units`). `total_amount` = konversi `T0`. Kurs dikunci di pesanan. Bug `jpy_rounding` memotong ke bawah (tanpa pembulatan setengah ke atas) untuk mata uang tanpa desimal, sehingga JPY bisa kurang 1 dari nilai yang benar.
9. **Biaya metode pembayaran** (dihitung saat bayar atau saat daftar opsi, dari `T0`):

   | Metode | Biaya (USD sen) |
   |---|---|
   | `platform_balance` | 0 |
   | `card` | `floor((T0 * 29 + 500) / 1000)` (2,9%) |
   | `ewallet` | `floor((T0 * 15 + 500) / 1000)` (1,5%) |
   | `bank_transfer` | 100 |

   Bug `surcharge_wrong_method` memakai 2,9% untuk `ewallet`.
10. **Total bayar** = konversi (`T0` + biaya metode) dengan kurs terkunci, dibulatkan sekali. `surcharge_amount` = total bayar dikurangi `total_amount`. Dengan definisi ini `total_amount + surcharge_amount` selalu persis sama dengan total bayar.

### 5.3 Baris tampilan dan "Pembulatan"
Baris ringkasan pesanan: tarif dasar (subtotal), pajak, biaya layanan, biaya platform. Tiap baris dikonversi dan dibulatkan sendiri dengan fungsi yang sama (langkah 8). Total (`total_amount`) adalah acuan. Selisih = `total_amount` dikurangi jumlah baris yang sudah dibulatkan. Bila tidak nol, ditampilkan sebagai baris **"Pembulatan"** (boleh negatif), sehingga jumlah baris selalu sama dengan total.

Pada tampilan pembayaran, setelah baris di atas (yang jumlahnya `total_amount`) ditambahkan satu baris **biaya metode** bernilai `surcharge_amount`, lalu **total bayar** = `total_amount + surcharge_amount`. Dengan begitu tidak perlu baris pembulatan kedua.

Rincian USD (`fare_subtotal`, `tax`, `service_fee`, `platform_fee`, `total_usd`) disimpan di `bookings.price_breakdown` (jsonb) saat pesanan dibuat, bersama `fx_rate`.

### 5.4 Contoh hitung (nilai konkret)

**Contoh 1: dua dewasa, satu transit (AC-17).** Dua segmen economy, keberangkatan 15 hari setelah tanggal acuan (`dayBp` 11000). Segmen 1 `base_price` 10000, segmen 2 `base_price` 20000.

| Langkah | Perhitungan | Sen USD |
|---|---|---|
| Tarif dewasa segmen 1 | 10000 x 1,10 | 11000 |
| Tarif dewasa segmen 2 | 20000 x 1,10 | 22000 |
| Subtotal (2 dewasa x 2 segmen) | 2 x (11000 + 22000) | 66000 |
| Pajak (sekali) | 10% x 66000 | 6600 |
| Biaya layanan | 300 x 2 penumpang x 2 segmen | 1200 |
| Basis platform `B` | 66000 + 6600 + 1200 | 73800 |
| Biaya platform | 2,5% x 73800 = 1845 (>= 200) | 1845 |
| **`T0`** | 73800 + 1845 | **75645** (USD 756,45) |

Biaya layanan USD 12,00 = 2 penumpang x 2 segmen x USD 3,00. Pajak sekali dari subtotal gabungan. Biaya platform sekali.

**Contoh 2: pajak gabungan lawan per segmen.** Satu dewasa, dua segmen dengan tarif 12145 sen masing-masing. Subtotal 24290, pajak gabungan `floor((24290 * 10 + 50)/100)` = 2429. Menghitung pajak per segmen memberi 1215 + 1215 = 2430, selisih 1 sen. Aturan benar adalah gabungan (2429). Selisih inilah yang dulu membuat `PRICE_CHANGED` palsu.

**Contoh 3: biaya platform dan minimum (AC-18).**

| `B` (sen) | 2,5% | Biaya platform |
|---|---|---|
| 4000 (USD 40,00) | 100 | **200** (minimum USD 2,00) |
| 8000 | 200 | 200 |
| 8020 | 200,5 dibulatkan 201 | 201 |
| 20000 (USD 200,00) | 500 | **500** (USD 5,00) |

**Contoh 4: biaya metode (AC-19).** `T0` = 20000 sen (USD 200,00).

| Metode | Biaya | Total bayar |
|---|---|---|
| `platform_balance` | 0 | USD 200,00 |
| `card` | 2,9% x 20000 = 580 | USD 205,80 |
| `ewallet` | 1,5% x 20000 = 300 | USD 203,00 |
| `bank_transfer` | 100 | USD 201,00 |

Dalam IDR (kurs 16000, yaitu 160 per sen USD): `total_amount` = 20000 x 160 = Rp 3.200.000. Dengan `card`: total bayar = 20580 x 160 = Rp 3.292.800, `surcharge_amount` = Rp 92.800.

**Contoh 5: round-trip dengan transit (satu pesanan, 3 segmen).** 1 dewasa + 1 anak, economy, IDR. Pergi: segmen 1 (`base_price` 11040) lalu segmen 2 (`base_price` 30000) dengan transit 120 menit (di dalam 60-480). Pulang: satu penerbangan langsung (`base_price` 40000), berangkat > 2 jam setelah tiba. Semua keberangkatan 14-29 hari setelah acuan (`dayBp` 11000).

| Segmen | Dewasa (x1,10) | Anak (x1,10 x 0,75) | Jumlah |
|---|---|---|---|
| 1 (11040) | 12144 | 9108 | 21252 |
| 2 (30000) | 33000 | 24750 | 57750 |
| 3 (40000) | 44000 | 33000 | 77000 |
| **Subtotal** | | | **156002** |

| Langkah | Perhitungan | Sen USD |
|---|---|---|
| Pajak (sekali) | floor((156002 x 10 + 50)/100) | 15600 |
| Biaya layanan | 300 x 2 penumpang x 3 segmen | 1800 |
| `B` | 156002 + 15600 + 1800 | 173402 |
| Biaya platform | 2,5% x 173402 = 4335,05 menjadi 4335 | 4335 |
| **`T0`** | 173402 + 4335 | **177737** |

Dalam IDR (160 per sen): tarif 24.960.320, pajak 2.496.000, biaya layanan 288.000, biaya platform 693.600. Jumlah 28.437.920 = `total_amount` (konversi 177737 x 160 = 28.437.920), jadi baris Pembulatan nol. Kursi ditahan 2 per segmen (dewasa + anak), 6 penahanan kursi sekaligus.

Bayar dengan `ewallet`: biaya metode = floor((177737 x 15 + 500)/1000) = 2666 sen. Total bayar USD = 180403, dalam IDR 28.864.480, `surcharge_amount` = 28.864.480 - 28.437.920 = 426.560. Bila refund 100% disetujui: nominal = `total_amount` x 100% = Rp 28.437.920. Biaya e-wallet Rp 426.560 tidak dikembalikan (AC-20).

**Contoh 6: baris Pembulatan.** Satu dewasa, satu segmen, tarif setelah faktor 5051 sen, JPY (kurs 150, yaitu 1,5 yen per sen, tanpa desimal).

| Baris | USD sen | JPY |
|---|---|---|
| Tarif | 5051 | 7577 (7576,5 naik) |
| Pajak | 505 | 758 (757,5 naik) |
| Biaya layanan | 300 | 450 |
| Biaya platform | 200 (minimum, 2,5% dari 5856 = 146) | 300 |
| Jumlah baris | | 9085 |
| `T0` / `total_amount` | 6056 | 9084 |
| **Pembulatan** | | **-1** |

Jumlah baris 9085 + Pembulatan (-1) = 9084 = total.

### 5.5 Penguncian harga
- Hasil pencarian menampilkan harga mulai dari (informasi). Ringkasan lengkap datang dari `POST /flights/quote` (bagian 6.1).
- `POST /bookings` mengirim `quoted_total` (jumlah dan mata uang) dan `itineraries` (id penerbangan). Server menghitung ulang dengan `computeQuote` dan membandingkan `total_amount` hasil hitung dengan `quoted_total.amount` (mata uang harus sama). Beda: `PRICE_CHANGED` dengan total baru. Sama: pesanan dibuat dan `fx_rate`, `price_breakdown`, `total_amount` dikunci.
- Pembayaran dan refund memakai mata uang dan kurs terkunci.

## 6. Quote dan pembuatan pesanan

### 6.1 Quote (`POST /flights/quote`)
Publik. Masukan: `itineraries` (satu atau dua daftar id penerbangan terurut: pergi, opsional pulang), jumlah penumpang, kabin, mata uang. Server:
1. Memuat penerbangan dengan satu kueri, menolak id yang tidak ada (`NOT_FOUND`, 404).
2. Memeriksa ulang aturan itinerary FR-S12 (rantai bandara, jendela transit 60-480 menit, kabin sama, tanpa bandara berulang, durasi total <= 36 jam), keberangkatan > `clock.now()`, dan pada round-trip jeda 2 jam. Pemeriksaan sama dengan pencarian (satu fungsi domain `validateItinerary`).
3. Menghitung `computeQuote` dan mengembalikan rincian baris (dengan Pembulatan), `total_amount`, `fx_rate`, dan harga USD.

Quote tidak menahan kursi dan tidak mengubah database. Quote memeriksa sisa kursi (`SOLD_OUT` bila kurang, sama dengan API); penahanan kursi baru terjadi saat pesanan dibuat. Di `POST /bookings`, `quoted_total.currency` harus sama dengan `currency` (`VALIDATION_FAILED`, `details.reason` = `currency_mismatch`).

### 6.2 Pembuatan pesanan (`POST /bookings`)
Pertama sapuan hold (8.7, transaksi sendiri). Lalu satu transaksi `withTx`:

1. **Kunci pemilik** untuk batas pesanan: `SELECT pg_advisory_xact_lock(lockKey('owner', $ownerKey))`, dengan `ownerKey` = `user:<id>` bila login, atau `guest:<guest_id>` bila tidak.
2. **Batas `PENDING`:** hitung `PENDING` milik pemilik yang hold-nya masih aktif. Bila >= 3: `TOO_MANY_PENDING`.
   ```sql
   SELECT count(*) FROM bookings
   WHERE status = 'PENDING' AND hold_expires_at > $now
     AND (user_id = $uid OR guest_id = $gid);
   ```
3. **Muat dan validasi penerbangan** segmen (tanpa kunci) dengan aturan 6.1 langkah 1-2.
4. **Hitung ulang harga** dan bandingkan dengan `quoted_total` (5.5). Beda: `PRICE_CHANGED`.
5. **Kurangi kursi atomik per segmen**, dalam urutan `id` penerbangan menaik (8.2). Satu saja gagal: batalkan seluruh transaksi dan balas `SOLD_OUT` (FR-B3, FR-B11).
6. **Buat `bookings`** (`PENDING`, `hold_expires_at = clock.now() + 15 menit`, `guest_id` bila guest, PNR, `adult_count`, `child_count`, `infant_count`, `price_breakdown`, `total_amount`, `currency`, `fx_rate`), **`booking_segments`** (`trip`, `position` 1-6, `seats`, snapshot penerbangan dan harga segmen), dan baris `booking_status_history` (null ke `PENDING`).
7. Commit. Respons memuat id, PNR, `hold_expires_at`, rincian harga. Cookie `booking_access` ditambah id baru, `guest_id` dibuat bila belum ada.

**PNR:** 6 karakter dari alfabet tanpa karakter membingungkan (tanpa `0`, `O`, `1`, `I`). Tabrakan ditangani oleh batasan unik dan diulang beberapa kali.

### 6.3 Drift chaos
Bila `price_drift_pct` = p != 0 dan `QA_MODE` aktif: hanya `POST /bookings` yang menghitung total drift = `round(total normal x (1 + p/100))`, dibulatkan setengah ke atas pada total akhir (mis. 253645 x 1,03 = 261254). `POST /flights/quote` selalu memakai harga normal. `price_breakdown` pesanan tetap harga normal (rincian tidak memuat baris selisih). Aturan:
- `quoted_total` sama dengan total normal: tolak `PRICE_CHANGED` dengan total drift sebagai total baru.
- `quoted_total` sama dengan total drift: terima dan buat pesanan dengan harga drift.
- Selain itu: `PRICE_CHANGED` dengan total drift.

Tidak ada drift acak. Perilaku ini memenuhi FR-Q3 (satu kali `PRICE_CHANGED`, lalu harga baru diterima).

### 6.4 Penumpang dan kontak (`PUT /bookings/{id}/passengers`)
Mengganti seluruh daftar penumpang dan kontak dalam satu transaksi (kunci pesanan, status `PENDING`, hold aktif). Validasi di `lib/domain/passengers` memakai konteks pesanan:
- Komposisi (jumlah per tipe) sama dengan `adult_count`, `child_count`, `infant_count`. Minimal 1 dewasa, bayi <= dewasa (database tidak memakai `CHECK` untuk ini, hanya aplikasi).
- Nama: 1-50 karakter latin, spasi, apostrof, tanda hubung, tanpa angka.
- Usia pada **tanggal keberangkatan segmen terakhir pesanan** (menurut zona bandara asal segmen itu): dewasa >= 12, anak 2-11, bayi < 2.
- Paspor wajib bila pesanan internasional (negara bandara asal segmen pertama berbeda dari negara bandara tujuan segmen terakhir arah pergi). Nomor 6-9 alfanumerik. Masa berlaku >= 6 bulan setelah tanggal tiba terakhir.
- Tanggal lahir tidak di masa depan. Kewarganegaraan kode 2 huruf.
- Kontak: email valid (maks 254), telepon 8-15 digit, `+` opsional. Kontak boleh kosong saat pesanan dibuat dan **wajib sebelum bayar**.

Data disimpan apa adanya (data palsu, tanpa enkripsi) dan hanya dikembalikan dimasking (4 digit terakhir paspor).

### 6.5 Pembatalan (`POST /bookings/{id}/cancel`)
Kunci baris pesanan. Status harus `PENDING`, selain itu `INVALID_STATE`. Hold habis: kedaluwarsakan lalu `HOLD_EXPIRED`. Selain itu: kursi semua segmen kembali (urut `id`), status `CANCELLED`, riwayat, dalam transaksi yang sama.

## 7. Pembayaran satu tombol dengan metode

### 7.1 Opsi pembayaran (`GET /bookings/{id}/payment-options`)
Pemilik. Untuk pesanan yang ada, server memanggil `computeQuote`-bagian-metode dari `price_breakdown.total_usd` (`T0`) dan `fx_rate` terkunci, lalu mengembalikan untuk tiap metode: kode, nama, biaya tambahan USD, `surcharge_amount`, dan total bayar dalam mata uang pesanan. Tidak mengubah database. Hanya pesanan `PENDING` yang punya opsi bayar. Untuk status lain server menjawab `INVALID_STATE` (409); hold habis menjawab `HOLD_EXPIRED` (410). Perubahan pilihan metode di UI hanya mengubah total yang tampil (FR-U8).

### 7.2 Bayar (`POST /bookings/{id}/pay`)
Body: `method` (`platform_balance`, `card`, `bank_transfer`, `ewallet`). Metode di luar daftar: `VALIDATION_FAILED`. Satu transaksi:

```
withTx:
  b = SELECT * FROM bookings WHERE id=$id FOR UPDATE            -- kunci baris
  if !canAccessBooking(ctx, b): NOT_FOUND (404)
  if b.status == TICKETED:  return 200 + pembayaran yang sudah ada (abaikan method baru)
  if b.status == EXPIRED or (b.status == PENDING and clock.now() >= b.hold_expires_at):
        expireIfDue(b)                 -- ubah status, kembalikan kursi, di-commit
        -> setelah commit: HOLD_EXPIRED (410)
  if b.status != PENDING:   INVALID_STATE
  if !passengersComplete(b) or contact kosong:  PASSENGERS_INCOMPLETE
  sur_usd = methodSurchargeUsd(method, b.price_breakdown.total_usd)
  paid    = convert(b.price_breakdown.total_usd + sur_usd, b.fx_rate)
  INSERT payments(booking_id, status='paid', method, amount=paid,
                  surcharge_amount = paid - b.total_amount, currency=b.currency, fx_rate=b.fx_rate,
                  paid_at=$now)   -- $now = clock.now()
  UPDATE passengers SET ticket_number = nextval('ticket_number_seq') ...   -- satu per penumpang
  UPDATE bookings SET status='TICKETED' WHERE id=$id AND status='PENDING'
  INSERT booking_status_history(PENDING -> TICKETED, actor_type)
```

Sifat:
- **Idempoten untuk `TICKETED`** (FR-P5, AC-6): panggilan kedua mengembalikan 200 dengan pembayaran yang sama, tanpa baris `payments` baru, apa pun `method` pada panggilan kedua.
- **Klik ganda dan panggilan serentak:** kunci `FOR UPDATE` membuat permintaan kedua menunggu, lalu melihat `TICKETED` dan memakai jalur idempoten (FR-X2). Cabang `double_pay` dijelaskan di 8.3.
- **Expire di-commit, error sesudahnya:** `expireIfDue` tidak boleh melempar galat di dalam transaksi, karena `ROLLBACK` akan membatalkan pengembalian kursi. Fungsi itu mengembalikan penanda, transaksi di-commit, baru handler melempar `HOLD_EXPIRED`. Pola yang sama berlaku untuk bayar, batal, dan penumpang.
- **Jam:** keputusan hold memakai `clock.now()` pada awal request, dibandingkan dengan `hold_expires_at` (`>=` berarti kedaluwarsa).
- **Nomor tiket:** satu per penumpang dari sequence `ticket_number_seq`, unik dan deterministik per instance.
- **Tanpa langkah lain:** tidak ada gateway, webhook, status menunggu, antrean, atau batas saldo. Hasil sinkron. Saldo Platform tidak punya saldo.
- **Mata uang dan jumlah:** `payments.amount` = total bayar (terkunci + biaya metode). Pesanan tetap memiliki `total_amount` tanpa biaya metode.
- **Bug terkait:** `surcharge_wrong_method` (tarif ewallet salah) di fungsi biaya metode, `expired_payable` (cek hold dilewati), `double_pay` (8.3).

## 8. Konkurensi

Perilaku di bagian ini wajib benar saat `BUGS` kosong (FR-X1 sampai FR-X8). Tiap skenario punya bug race sengaja untuk latihan (PRD bagian 11).

### 8.1 Prinsip
1. **Urutan kunci global satu arah:** (1) kunci advisory pemilik, (2) baris `bookings` (urut `id` bila banyak, sapuan dengan `SKIP LOCKED`), (3) baris `flights` urut `id` menaik. Tidak ada transaksi yang mengambil kunci menurut urutan terbalik.
2. **Perubahan status hanya di bawah kunci baris pesanan** dengan kondisi status pada `UPDATE` dan pemeriksaan `rowCount`. Pengembalian kursi selalu dalam transaksi yang sama dengan perubahan status itu.
3. **Kursi dengan `UPDATE` bersyarat**, tidak pernah baca-lalu-tulis.
4. **Kunci advisory** lewat satu fungsi `lockKey(scope, id)` = `hashtextextended(scope || ':' || id, 0)`, dipakai bersama di semua tempat agar tidak ada dua gaya yang saling tak terlihat.
5. **Jaring pengaman:** `CHECK (seats_left >= 0 AND seats_left <= seats_total)` di tabel dan ulang otomatis `withTx` untuk `40P01`/`40001`. Pengulangan dicatat (`deadlock_retry`) dan tes menegaskan jumlahnya nol.

### 8.2 FR-X1: kursi terakhir diperebutkan
Dua pesanan serentak untuk kursi terakhir sebuah segmen: tepat satu berhasil, satu `SOLD_OUT`.

```sql
-- untuk tiap segmen, urut id penerbangan menaik
UPDATE flights
SET seats_left = seats_left - $seats
WHERE id = $flight_id AND seats_left >= $seats
RETURNING seats_left;
-- 0 baris  =>  SOLD_OUT (batalkan seluruh transaksi)
```
Pernyataan tunggal ini atomik: baris dikunci, kondisi dievaluasi ulang setelah kunci didapat (perilaku `READ COMMITTED`), sehingga pemenang kedua melihat `seats_left` yang sudah berkurang. Mengambil kunci baris penerbangan lewat `UPDATE` berurutan `id` juga memberi urutan kunci yang benar tanpa `SELECT ... FOR UPDATE` terpisah.

**Bug `race_oversell`** (cabang `INTENTIONAL-BUG: race_oversell` pada fungsi `holdSeats`):
```ts
if (isBugActive('race_oversell')) {
  const { seats_left } = await q('SELECT seats_left FROM flights WHERE id=$1', [id]);   // baca tanpa kunci
  if (seats_left < seats) throw SOLD_OUT;
  await q('UPDATE flights SET seats_left=$2 WHERE id=$1', [id, seats_left - seats]);   // tulis nilai basi
} else { /* UPDATE bersyarat di atas */ }
```
Dua transaksi membaca `seats_left = 1`, keduanya menulis 0, keduanya sukses: kursi terjual dua kali, tetapi `CHECK` tidak dilanggar karena nilai yang ditulis tidak negatif. Itu sebabnya jejak bug terlihat sebagai pesanan lebih banyak daripada kursi, bukan sebagai error 500.

### 8.3 FR-X2: bayar serentak
Dua `POST /pay` serentak: tepat satu baris `payments`, kedua respons 200 dengan pembayaran yang sama. Mekanismenya: `SELECT ... FROM bookings WHERE id = $1 FOR UPDATE` di awal transaksi bayar. Transaksi kedua menunggu sampai yang pertama commit, lalu melihat `TICKETED` dan mengembalikan jalur idempoten (7.2). `payments` sengaja tidak memakai indeks unik per pesanan agar bug dapat dibuat.

**Bug `double_pay`** (cabang di `payBooking`):
```ts
if (isBugActive('double_pay')) {
  // baca tanpa FOR UPDATE, dan status TICKETED diperlakukan seperti PENDING (tanpa jalur idempoten)
  const b = await q('SELECT * FROM bookings WHERE id=$1', [id]);
  /* lanjut INSERT payments dan UPDATE status tanpa guard status */
}
```
Dua permintaan serentak, atau klik ganda berurutan, sama-sama menyisipkan `payments`, menghasilkan dua baris dan dua riwayat `TICKETED`.

### 8.4 FR-X3: bayar serentak dengan batal
Keduanya mengambil `FOR UPDATE` pada pesanan yang sama. Yang pertama menang. Bila bayar menang, batal melihat `TICKETED` dan mendapat `INVALID_STATE` (kursi tidak diubah). Bila batal menang, bayar melihat `CANCELLED` dan mendapat `INVALID_STATE`, kursi sudah kembali sekali. Kursi selalu konsisten dengan status akhir karena pengembalian terjadi hanya dalam transisi `PENDING -> CANCELLED` yang dijaga kondisi status.

### 8.5 FR-X4: bayar serentak dengan hold habis
Sapuan memakai `FOR UPDATE SKIP LOCKED`. Bila bayar sedang memegang kunci baris, sapuan melewati pesanan itu dan keputusan hold diambil oleh bayar sendiri (`clock.now() >= hold_expires_at`). Bila sapuan menang lebih dulu, pesanan `EXPIRED` dan bayar mendapat `HOLD_EXPIRED`. Bila bayar menang, status `TICKETED` dan sapuan tidak menyentuhnya (kondisi `status = 'PENDING'`). Hasil: tidak pernah ada status ganda, pembayaran yang dimulai sebelum batas hold berhasil, sesudahnya `HOLD_EXPIRED`. Jam yang dipakai adalah jam awal request, sehingga menunggu kunci tidak mengubah keputusan.

### 8.6 FR-X5: keputusan refund serentak
Setujui dan tolak (atau dua persetujuan) serentak: kedua langkah mengambil kunci baris pesanan dan memeriksa `status = 'REFUND_REQUESTED'` di bawah kunci. Pemenang mengubah status. Lawannya mendapat `INVALID_STATE`. Pengembalian kursi hanya ada pada jalur setujui yang sudah lolos pemeriksaan itu, jadi paling banyak sekali. Bug `refund_no_seat` melewatkan pengembalian kursi pada jalur setujui.

### 8.7 FR-X6 dan FR-X7: batas PENDING dan pelepasan kursi

**FR-X6, empat pembuatan pesanan serentak oleh pemilik yang sama:** langkah pertama transaksi adalah `pg_advisory_xact_lock(lockKey('owner', ownerKey))`. Empat transaksi mengantre per pemilik. Tiap transaksi menghitung `PENDING` aktif setelah mendapat kunci, sehingga yang keempat melihat 3 dan menerima `TOO_MANY_PENDING`.

**Bug `race_pending_limit`:** melewatkan `pg_advisory_xact_lock` (hitung tanpa kunci). Empat transaksi sama-sama menghitung 0 sampai 2 dan semuanya lolos, sehingga pemilik memegang lebih dari 3 pesanan `PENDING`.

**FR-X7, sapuan hold dan batal pada pesanan yang sama:**
```
sweep(now):                                           -- transaksi sendiri
  ids = SELECT id FROM bookings
        WHERE status='PENDING' AND hold_expires_at <= $now
        ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 500
  UPDATE bookings SET status='EXPIRED' WHERE id = ANY(ids)
  INSERT booking_status_history ... (PENDING -> EXPIRED, actor_type 'system')
  for (flight_id, seats) in (SELECT flight_id, sum(seats) FROM booking_segments
                             WHERE booking_id = ANY(ids) GROUP BY flight_id ORDER BY flight_id):
      UPDATE flights SET seats_left = seats_left + seats WHERE id = flight_id   -- urut id menaik
  ulang sampai kurang dari 500 pesanan
```
Batal mengambil `FOR UPDATE` biasa pada pesanan itu. Karena sapuan memakai `SKIP LOCKED`, sapuan melewati pesanan yang sedang dibatalkan, dan batal yang lebih dulu selesai mengubah status ke `CANCELLED` sehingga sapuan tak lagi mencocokkan `status = 'PENDING'`. Kebalikannya, bila sapuan menang, batal melihat `EXPIRED`, tidak mengembalikan kursi lagi, dan menjawab `HOLD_EXPIRED`. Kursi dikembalikan tepat sekali.

**Bug `race_seat_double_release`** (cabang di `cancelBooking`):
```ts
if (isBugActive('race_seat_double_release')) {
  const b = await q('SELECT * FROM bookings WHERE id=$1', [id]);       // tanpa FOR UPDATE
  if (b.status === 'PENDING') {                                         // cek lalu tulis, tanpa guard
    await q("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [id]);
    await releaseSeats(b);                                              // kembalikan kursi tanpa syarat
  }
}
```
Bila sapuan mengubah pesanan ke `EXPIRED` dan mengembalikan kursi di antara `SELECT` dan `UPDATE`, kursi dikembalikan dua kali. Akibatnya `seats_left` melebihi seharusnya (bila belum melewati `seats_total`, `CHECK` tidak menangkapnya). Bug `seat_leak_cancel` (berbeda) melewatkan pengembalian kursi pada batal.

### 8.8 FR-X8: tanpa deadlock pada pesanan multi-segmen
Dua pesanan serentak dengan segmen yang sama dalam urutan berlawanan, mis. pesanan 1 menyentuh penerbangan A lalu B, pesanan 2 menyentuh B lalu A. Karena kedua transaksi **mengurutkan id penerbangan menaik sebelum mengambil kunci**, keduanya mengambil A dulu lalu B, jadi tidak ada siklus tunggu. Hal yang sama berlaku untuk pengembalian kursi (batal, refund, sapuan): daftar id selalu diurutkan sebelum diperbarui. Sapuan, batal, dan refund mengambil kunci pesanan lebih dulu, lalu penerbangan terurut, sesuai urutan global (8.1). Pembuatan pesanan hanya mengambil kunci advisory lalu penerbangan terurut, dan tidak menunggu baris pesanan lain, jadi tidak membentuk siklus dengan sapuan.

Tes menjalankan kedua pesanan serentak berulang dan menegaskan **nol** `deadlock_retry`.

### 8.9 Cabang bug tidak memengaruhi jalur benar
Tiap bug race ditulis sebagai cabang tersendiri pada satu fungsi, dengan pola:
```ts
// INTENTIONAL-BUG: <id>
if (isBugActive('<id>')) { return buggyVersion(...); }
return correctVersion(...);
```
Jalur benar tidak diubah, tidak dibagi dengan cabang bug, dan tidak berefek bila bug mati. Setiap bug punya tes yang lulus saat bug mati dan menunjukkan perilaku salah saat bug hidup. Nama dan id bug tidak pernah muncul di UI, respons, header, atau log.

## 9. Refund

### 9.1 Pengajuan
`POST /bookings/{id}/refund-request` dengan `reason` (maks 500 karakter). Di bawah kunci pesanan:
- Status harus `TICKETED`, selain itu `INVALID_STATE`.
- Waktu acuan = `depart_at` segmen pertama (`position = 1`). Selisih = `depart_at - clock.now()`.
  - Selisih <= 0 (sudah berangkat): `REFUND_NOT_ALLOWED`.
  - Selisih > 24 jam: **100%**.
  - Selisih <= 24 jam (dan > 0): **50%** (tepat 24 jam termasuk 50%).
- **Nominal** = `round_half_up(bookings.total_amount * persen / 100)` dalam satuan terkecil mata uang pesanan. Dasarnya `total_amount` (total terkunci **termasuk biaya platform**), **bukan** `payments.amount`, sehingga biaya metode pembayaran tidak ikut dan tidak dikembalikan (FR-R3). Bug `refund_includes_surcharge` memakai `payments.amount`.
- Simpan `refund_percent` dan `refund_amount` di baris `payments`, `refund_reason` dan `refund_requested_at` di pesanan, ubah ke `REFUND_REQUESTED`, tulis riwayat.

Untuk contoh 5 (bagian 5.4): refund 100% = Rp 28.437.920. Refund 50% = round_half_up(28.437.920 x 50 / 100) = Rp 14.218.960.

### 9.2 Keputusan admin
- **Setuju** (`.../refund/approve`): kunci pesanan, status harus `REFUND_REQUESTED`. Kembalikan kursi semua segmen (urut `id`), `payments.status = 'refunded'`, pesanan `REFUNDED`, riwayat, `audit_logs`. Nominal tidak dapat diubah admin. Persetujuan tetap boleh bila keberangkatan sudah lewat sejak pengajuan, karena kelayakan ditentukan saat pengajuan (FR-R5).
- **Tolak** (`.../refund/reject`): alasan wajib. Pesanan kembali `TICKETED`. Kolom refund pada pesanan (`refund_reason`, `refund_requested_at`, `refund_decision_reason`) dan pada `payments` (`refund_amount`, `refund_percent`) dikosongkan. Riwayat status dan `audit_logs` tetap mencatat alasan penolakan dan nominal yang dibatalkan.
- Persetujuan dan penolakan serentak: 8.6.

## 10. Auth, sesi, dan akses

### 10.1 Akun dan sesi
- Daftar: email unik tanpa memperhatikan huruf besar/kecil (indeks pada `lower(email)`), password >= 8 karakter, hash argon2. Email sudah terdaftar: `EMAIL_TAKEN` (409).
- Login: cocokkan email dan password. Gagal: 401 dengan pesan generik. Dibatasi 5 percobaan per menit per IP.
- Sesi: JWT HS256 (`jose`) di cookie `session`, `HttpOnly`, `SameSite=Lax`, `Secure` saat HTTPS, berlaku 8 jam. Klaim: `sub`, `role`, `session_epoch`, `exp`. `exp` diisi dan diverifikasi dengan `clock.now()` (`jwtVerify` dengan `currentDate`), jadi kedaluwarsa 8 jam dapat diuji dengan memajukan jam.
- Setiap request terautentikasi membandingkan `session_epoch` dengan `qa_settings.session_epoch`. Rute yang butuh login: beda atau kedaluwarsa menghasilkan 401 `UNAUTHENTICATED` dan UI menampilkan banner lalu mengarahkan ke login dan kembali ke halaman semula (FR-A5, FR-U3). Rute publik: cookie dengan epoch lama diperlakukan seolah tidak ada dan dihapus lewat `Set-Cookie`.
- Logout menghapus cookie.

### 10.2 Akses pesanan
Fungsi `canAccessBooking(ctx, booking)` benar bila salah satu:
1. Pengguna login dan `booking.user_id == session.sub`.
2. `booking.id` ada di cookie `booking_access` yang valid (tanda tangan, `session_epoch`, belum kedaluwarsa).

Gagal: **404** `NOT_FOUND` dengan pesan sama untuk id yang tidak ada maupun milik orang lain (FR-A8). Admin memakai endpoint `/admin/*` (cek peran `admin`, 403 bagi non-admin), bukan jalur pemilik. Bug `idor_booking` melewatkan pemeriksaan ini di `GET /bookings/{id}`.

### 10.3 Cookie guest
- `booking_access`: JWT bertanda tangan berisi daftar id pesanan (maksimal 20, yang terlama dibuang), `session_epoch`, masa berlaku 7 hari. Ditambah saat membuat pesanan sebagai guest dan saat `/manage` cocok.
- `guest_id`: uuid acak, **tidak ditandatangani**, dibuat pada pembuatan pesanan guest pertama, `HttpOnly`, `SameSite=Lax`, berumur panjang. Dipakai hanya untuk menghitung batas 3 `PENDING` guest dan disimpan di `bookings.guest_id`. Menghapus cookie dapat menghindari batas, diterima untuk sandbox.
- `locale`: bahasa pilihan (`id` atau `en`).

### 10.4 Lookup guest (`POST /bookings/lookup`)
Cari `pnr = $1 AND lower(contact_email) = lower($2)`. Cocok: tambah id ke cookie akses dan kembalikan pesanan. Tidak cocok: `NOT_FOUND` dengan pesan generik yang sama untuk PNR tak ada maupun email salah. Dibatasi 10 percobaan per menit per IP.

### 10.5 Perlindungan permintaan dan pembatas laju
- Pemeriksaan `Origin` **tidak diterapkan** (keputusan: `SameSite=Lax` cukup untuk instance lokal). Bila diterapkan kelak: `Origin` kosong diizinkan untuk klien non-browser, selain itu harus sama dengan `NEXT_PUBLIC_APP_URL`, kode 403 `FORBIDDEN`.
- `JWT_SECRET` wajib. Aplikasi menolak start tanpa itu.
- Pembatas laju: peta di memori proses, jendela tetap 1 menit, kunci = IP (alamat soket). Batas: login 5, pencarian 60, lookup 10 per menit (FR-A6). Melampaui: `RATE_LIMITED` (429) dengan `Retry-After`. Isi peta dikosongkan saat reset. Ini satu-satunya state di memori proses (diterima untuk sandbox).

## 11. Alat QA: chaos, bug, jam, reset

### 11.1 Chaos
Pengaturan di `qa_settings` (`latency_ms`, `error_rate` 0-1, `price_drift_pct`). `withApi` membacanya dan, untuk endpoint selain `/qa/*`, `/auth/*`, `/health`:
1. Menunggu `latency_ms` bila > 0.
2. Dengan peluang `error_rate` mengembalikan HTTP 500 `INTERNAL_ERROR` **sebelum** menjalankan handler (tanpa efek samping di database), sehingga aksi yang gagal aman diulang oleh klien.
3. `price_drift_pct` dipakai perhitungan harga saat pembuatan pesanan (6.3).

Chaos **tidak** direset oleh reset (FR-Q1). Diatur lewat `PUT /qa/chaos`.

### 11.2 Bug sengaja
`BUGS` dibaca saat start menjadi himpunan id. Id tak dikenal menghentikan start (mencegah salah ketik diam-diam). Helper `isBugActive('id')` mengembalikan boolean dan dipakai pada tepat satu cabang per bug, ditandai komentar `INTENTIONAL-BUG: <id>`. Log start, panel QA, dan `GET /qa/bugs` hanya menampilkan jumlah (`active_count`). Nama dan id tidak pernah dikirim ke klien atau dicatat. Perubahan butuh restart.

Peta bug ke titik cabang:

| Bug | Fungsi / titik |
|---|---|
| `infant_gt_adult` | validasi komposisi pencarian dan pesanan |
| `return_before_depart` | validasi tanggal pulang dan batas `$8` pencarian pulang |
| `sort_price_text` | pembanding sortir harga |
| `tz_wrong` | pemformat waktu tiba pada hasil |
| `jpy_rounding` | konversi mata uang (`dec` JPY) |
| `seat_leak_cancel` | pengembalian kursi saat batal |
| `double_pay`, `expired_payable`, `surcharge_wrong_method` | `payBooking`, fungsi biaya metode |
| `layover_min_ignored` | pembangun kueri itinerary (batas bawah transit) |
| `transit_fee_once` | langkah 4 `computeQuote` |
| `platform_fee_min_ignored` | langkah 6 `computeQuote` |
| `refund_no_seat`, `refund_includes_surcharge` | jalur setujui refund, hitung nominal |
| `idor_booking` | `canAccessBooking` di `GET /bookings/{id}` |
| `race_oversell`, `race_pending_limit`, `race_seat_double_release` | `holdSeats`, kunci advisory pemilik, `cancelBooking` |

Catatan untuk kunci jawaban: `expired_payable` hampir tidak dapat dipicu lewat UI karena halaman pesanan menyapu hold saat dibuka. Hanya terpicu lewat API langsung setelah jam dimajukan (PRD 17.5).

### 11.3 Majukan jam
`POST /qa/time/advance {minutes}` dengan `minutes` bilangan bulat 1-10080: `UPDATE qa_settings SET time_offset_minutes = time_offset_minutes + $1`. Dampak: hold, refund 24 jam, "sudah terbang", `exp` sesi, dan harga bila `DYNAMIC_PRICING=true`.

### 11.4 Reset dan seed
**`POST /qa/reset`** (admin, `QA_MODE`), satu transaksi:
1. Kunci advisory eksklusif agar tidak ada reset ganda.
2. `TRUNCATE` tabel transaksi (`booking_status_history`, `payments`, `passengers`, `booking_segments`, `bookings`, `audit_logs`).
3. Hapus pengguna yang bukan seed (`DELETE FROM users WHERE NOT is_seed`), pulihkan pengguna seed ke kondisi awal.
4. `UPDATE flights SET seats_left = seats_total`.
5. `UPDATE qa_settings SET time_offset_minutes = 0, session_epoch = session_epoch + 1`. **`latency_ms`, `error_rate`, `price_drift_pct` tidak diubah.**
6. Kosongkan pembatas laju.

Reset **tidak** membangkitkan ulang data referensi.

**`POST /qa/seed`**: menjalankan reset, lalu menghapus dan membangkitkan ulang `airports`, `airlines`, `flights`, `fx_rates` dari `SEED` dan `SEED_BASE_DATE`, dan menyimpan `seed_base_date` di `qa_settings`. Karena `booking_segments.flight_id` menunjuk `flights`, reset selalu mendahului supaya tidak ada pesanan menggantung.

Setelah reset, semua JWT sesi dan cookie akses lama bernilai epoch lama: ditolak (401) pada rute yang butuh login, diperlakukan tanpa cookie pada rute publik (10.1). Target reset < 30 dtk.

### 11.5 Pengamanan fitur QA
`QA_MODE` dicek di tiap handler `/qa/*` (404 bila mati). Panel `/admin/qa` tidak dirender bila mati. Bila `QA_MODE=true` bersama `NODE_ENV=production`, aplikasi hanya mencetak peringatan di log saat start (tidak menolak start).

## 12. Penanganan error dan validasi

- **Batas sistem:** semua input API divalidasi Zod. Galat validasi menjadi `VALIDATION_FAILED` dengan `details` berisi jalur field (untuk menaut error ke field di UI, FR-U6).
- **Kelas galat:** `AppError(code, message, details)` untuk kegagalan yang diharapkan. Kode dan status HTTP mengikuti PRD 14.6 (mis. `PRICE_CHANGED`, `SOLD_OUT`, `INVALID_STATE`, `TOO_MANY_PENDING`, `REFUND_NOT_ALLOWED`, `EMAIL_TAKEN` = 409, `HOLD_EXPIRED` = 410, `RATE_LIMITED` = 429). Galat lain menjadi `INTERNAL_ERROR` 500 tanpa stack trace atau pesan database ke klien. Stack dicatat di log dengan `request_id`.
- **Pesan:** bahasa mengikuti pilihan pengguna (cookie `locale`, lalu `Accept-Language`).
- **Transaksi:** `withTx` mengulang deadlock dan kegagalan serialisasi hingga 3 kali, lalu `INTERNAL_ERROR`. Aksi yang perlu mem-commit efek samping sebelum galat (kedaluwarsa hold) memakai pola "commit lalu lempar" (7.2).
- **Dua tab:** aksi pada pesanan yang statusnya sudah berubah menghasilkan `INVALID_STATE` dengan pesan yang menyebut status saat ini (FR-U7).
- **Konsistensi:** tidak ada perubahan status di luar fungsi transisi. Tiap transisi menulis riwayat di transaksi yang sama.

## 13. Observabilitas

- Log JSON satu baris per request: `request_id`, metode, path, status, durasi ms, `user_id` (bila ada), `code` (bila error). Tidak mencatat body, password, token, isi `BUGS`, atau id bug.
- Log domain: setiap transisi status (`booking_id`, dari, ke), sapuan hold (jumlah pesanan), reset dan seed (durasi), `deadlock_retry`.
- Log start: versi, `QA_MODE`, `DYNAMIC_PRICING`, jumlah bug aktif, `SEED`, `SEED_BASE_DATE`, peringatan bila `QA_MODE` bersama production.
- `GET /health`: `SELECT 1` ke database. `{"status":"ok"}` atau 503.
- Tidak ada sistem metrik terpisah. Audit tersedia lewat `booking_status_history` dan `audit_logs`.

## 14. Strategi pengujian

### 14.1 Level

| Level | Cakupan | Alat |
|---|---|---|
| Unit | `domain`: `computeQuote` (semua faktor, bayi, anak, pajak gabungan, biaya layanan per segmen, biaya platform dan minimum, biaya metode, konversi dan pembulatan JPY/IDR/USD, baris Pembulatan), `validateItinerary` (batas 60 dan 480 menit tepat, 36 jam, bandara berulang, kabin beda), validasi penumpang (batas usia, paspor 6 bulan), persentase dan nominal refund (tepat 24 jam, 24 jam kurang 1 menit, tanpa biaya metode), tabel transisi status | Vitest |
| Integrasi | Service dengan PostgreSQL nyata (`flight_sandbox_test`): pencarian langsung, 1 dan 2 transit pada seed kecil, quote, pesanan multi-segmen all-or-nothing, hold, sapuan, bayar idempoten dan metode, refund, reset dan `session_epoch`, seed ulang | Vitest |
| Konkurensi | FR-X1 sampai FR-X8 (14.3) | Vitest, pool koneksi paralel |
| API | Tiap endpoint: validasi, kode error dan status HTTP, otorisasi (non-pemilik 404, non-admin 403), cookie akses, cookie dengan epoch lama pada endpoint publik | Vitest atau koleksi dari `openapi.yaml` |
| E2E UI | Alur AC-1 sampai AC-24 memakai `data-testid` | Playwright |
| Non-fungsional | Aksesibilitas dasar (axe), responsif 360 px, performa pencarian transit (p95 < 1 dtk pada seed penuh) | Playwright + axe |
| Bug | Tiap bug katalog: lulus saat mati, menunjukkan perilaku salah saat hidup | Vitest dan Playwright |

Waktu pada tes memakai `qa_settings.time_offset_minutes` atau `clock` yang dapat disuntik, tanpa `sleep` nyata. Tes berjalan dengan `BUGS` kosong kecuali tes bug.

### 14.2 Contoh kasus penting
- 20 permintaan serentak membuat pesanan 1 penumpang pada segmen dengan `seats_left = 5`: tepat 5 berhasil, 15 `SOLD_OUT`, `seats_left = 0` (FR-X1).
- 10 permintaan `pay` serentak pada satu pesanan: tepat satu baris `payments`, semuanya 200 dengan pembayaran sama (FR-X2).
- `pay` dan `cancel` serentak: tepat satu berhasil, lawannya `INVALID_STATE`, kursi konsisten (FR-X3).
- `pay` di sekitar batas hold: tidak pernah ada status ganda (FR-X4).
- Dua keputusan refund serentak: kursi kembali sekali (FR-X5).
- Empat pembuatan pesanan serentak: maksimal 3 `PENDING` (FR-X6).
- Sapuan dan batal serentak: kursi kembali sekali (FR-X7).
- Dua pesanan multi-segmen dengan segmen sama urutan berlawanan: nol `deadlock_retry` (FR-X8).
- Pencarian dengan dua transit pada pasangan hub terjauh: hasil sesuai aturan FR-S12 dan p95 < 1 dtk.
- Itinerary dengan transit 59 dan 481 menit tidak muncul. 60 dan 480 menit muncul.

### 14.3 Memicu permintaan serentak
Tujuannya permintaan yang benar-benar overlap, bukan berurutan cepat.
- **Tes integrasi (service):** buka N koneksi dari pool (`pool.max >= N`), siapkan N pemanggilan service, mulai semuanya dengan satu `await Promise.all(...)` setelah gerbang bersama (satu `Promise` yang diselesaikan bersamaan). Tiap koneksi punya transaksinya sendiri sehingga kunci baris benar-benar bersaing.
- **Tes API/e2e:** `Promise.all` dari N `fetch` ke server berjalan, atau dua konteks Playwright yang menekan tombol hampir bersamaan. Untuk pengamatan manual penguji dapat memakai alat sendiri (curl paralel dengan `xargs -P`, atau k6).
- **Penegasan atas invarian, bukan urutan:** (jumlah sukses, jumlah `SOLD_OUT`, `seats_left`, jumlah baris `payments`, jumlah `PENDING`, jumlah `deadlock_retry`). Tes bug (bug hidup) mengulang skenario hingga 50 kali karena jadwal interleaving tidak deterministik. Tes lulus bila setidaknya sekali invarian terlanggar. Tes jalur benar (bug mati) mengulang jumlah yang sama dan menegaskan invarian tidak pernah terlanggar.
- **Menahan kunci untuk antrean deterministik (hanya jalur benar):** satu koneksi tes membuka `BEGIN; SELECT ... FOR UPDATE` pada pesanan, N permintaan dikirim (semuanya menunggu), lalu koneksi itu `COMMIT`. Ini membuktikan permintaan menunggu kunci dan hasilnya serial. Teknik ini tidak berlaku untuk bug yang melepas kunci (`double_pay`, `race_oversell`), karena bug itu memang tidak menunggu.

### 14.4 Peta kriteria penerimaan ke desain dan tes

| AC | Dilayani oleh | Tes utama |
|---|---|---|
| AC-1, AC-2 | Bagian 4 (pencarian, validasi) | integrasi, e2e |
| AC-3, AC-4 | Bagian 6.2 dan 8.2 | integrasi, konkurensi |
| AC-5, AC-6, AC-7 | Bagian 7.2 | integrasi, e2e |
| AC-8 | Bagian 8.7 dan 11.3 | integrasi (jam), e2e |
| AC-9 | Bagian 6.2 langkah 1-2 dan 8.7 | integrasi, konkurensi |
| AC-10, AC-11 | Bagian 9 | unit (persentase), integrasi |
| AC-12, AC-13 | Bagian 10.2 sampai 10.4 | API |
| AC-14 | Bagian 11.4 dan 11.5 | integrasi |
| AC-15 | Bagian 5.1 dan 5.3 | unit, e2e |
| AC-16 | Bagian 4.3 sampai 4.4 | integrasi (seed kecil), unit (`validateItinerary`) |
| AC-17 | Bagian 5.2 langkah 3-4 dan contoh 1 | unit |
| AC-18 | Bagian 5.2 langkah 6 dan contoh 3 | unit |
| AC-19 | Bagian 5.2 langkah 9-10, 7.1, 7.2 dan contoh 4 | unit, API, e2e |
| AC-20 | Bagian 9.1 dan contoh 5 | unit, integrasi |
| AC-21 | Bagian 8.2 | konkurensi |
| AC-22 | Bagian 8.3 | konkurensi |
| AC-23 | Bagian 8.4 | konkurensi |
| AC-24 | Bagian 8.6 dan 8.7 | konkurensi |

## 15. Risiko teknis

| Risiko | Penjelasan | Mitigasi |
|---|---|---|
| Oversell kursi | Dua pesanan menahan kursi terakhir bersamaan | `UPDATE` bersyarat urut `id`, `CHECK` di tabel, tes konkurensi FR-X1 |
| Deadlock multi-segmen | Urutan kunci berbeda antar transaksi (hingga 6 segmen) | Urutan kunci global satu arah (8.1). Daftar id selalu diurutkan. Tes menegaskan nol `deadlock_retry` |
| Pengulangan menutupi deadlock | `withTx` mengulang otomatis | Pengulangan dicatat dan tes menegaskan nol |
| Pencarian transit lambat | Perangkaian dua transit dapat menghasilkan banyak kombinasi | Hanya lewat hub, jendela transit 60-480 menit, batas 36 jam, `LIMIT` kandidat, indeks tepat, tes performa pada pasangan hub terjauh |
| Pemotongan kandidat | `LIMIT` memotong itinerary lambat | Dipasang sebagai pengaman, jauh di atas jumlah kandidat seed, dicatat sebagai shortcut (4.4) |
| Harga berbeda antar layar | Perhitungan ganda di beberapa tempat | Satu fungsi `computeQuote`, total dibandingkan hanya dengan hasil fungsi itu |
| `PRICE_CHANGED` palsu | Pajak per segmen vs gabungan | Pajak gabungan sekali, kedua sisi memakai fungsi sama |
| Hold tidak dilepas | Tidak ada worker | Pelepasan malas di pencarian, pembuatan pesanan, dan akses langsung. Sapuan idempoten |
| Kursi kembali dua kali | Batal, sapuan, refund bersaing | Pengembalian hanya dalam transisi status yang dijaga kunci dan kondisi status |
| Dua baris pembayaran | Klik ganda atau panggilan API ganda | Kunci baris dan jalur idempoten. Sengaja tanpa indeks unik agar `double_pay` dapat dibuat |
| Pembulatan mata uang | Selisih satuan terkecil, JPY dan IDR tanpa desimal | Aritmetika integer, pembulatan sekali di total, baris Pembulatan, tes per mata uang |
| Harga berubah karena jam | Faktor hari bergantung tanggal | Harga statis default (`seed_base_date`). Dinamis hanya dengan `DYNAMIC_PRICING=true` |
| Zona waktu | Jam tiba, "hari ini", hari lokal bandara salah lintas zona | Simpan UTC, tampil dengan zona IANA bandara, tes beberapa zona |
| Fitur QA bocor | `QA_MODE` aktif di tempat salah | Default mati, cek di tiap endpoint, peringatan bila bersama production |
| Bug bocor ke penguji | `BUGS` terbaca dari `.env` dan komentar `INTENTIONAL-BUG` terbaca di kode | UI, API, dan log tidak pernah menampilkan nama. Ini hanya mencegah bocor tidak sengaja. Latihan formal butuh paket tanpa `facilitator/` dan tanpa komentar penanda (PRD 16) |
| Sesi lama setelah reset | Id pengguna atau pesanan tak lagi valid | `session_epoch` di JWT dan cookie akses. Endpoint publik mengabaikan cookie basi |
| Enumerasi PNR | Menebak PNR dan email lewat `/manage` | Pesan generik dan pembatas laju 10/menit |
| `guest_id` dapat dihapus | Batas `PENDING` guest dapat dihindari | Diterima untuk sandbox |
| Kebocoran data pribadi di log | Body dicatat tidak sengaja | Log tidak mencatat body, hanya email bila perlu |

## 16. Asumsi dan keterlacakan ke PRD

### 16.1 Asumsi yang saya ambil (PRD belum menentukan)
1. **Bentuk request pencarian pulang:** `leg: "return"` dengan `outbound_itinerary` (daftar id penerbangan pergi). Server menurunkan waktu tiba sendiri. PRD 14.4 menyebut `outbound_arrive_at` atau `outbound_itinerary`.
2. **Batas transit inklusif:** 60 dan 480 menit sama-sama diterima.
3. **Itinerary langsung tidak dipotong `LIMIT`**, sedangkan 1 dan 2 transit dibatasi 2000 dan 3000 kandidat. Angka ini usulan.
4. **Urutan pemotongan kandidat** menurut durasi total (shortcut yang dicatat di 4.4).
5. **Indeks tambahan** `flights (origin_id, cabin, depart_at)` diperlukan untuk `f1` dan `f2` dua transit. Perlu dimasukkan ke DATABASE.md bila belum ada.
6. **`GET /bookings/{id}/payment-options`** untuk pesanan bukan `PENDING` menjawab `INVALID_STATE` (sama seperti API 4.7).
7. **Drift chaos** memakai dua quote (normal dan drift) dan satu kali `PRICE_CHANGED` (6.3).
8. **`schedule_from` dan `schedule_until`** = `seed_base_date` dan `seed_base_date + 29`.
9. **Penumpang internasional** dinilai dari negara bandara asal segmen pertama dan bandara tujuan segmen terakhir arah pergi.
10. **Biaya metode dihitung dari `T0` terkunci** (termasuk biaya platform). `surcharge_amount` = total bayar dikurangi `total_amount`.
11. **Refund disetujui setelah berangkat tetap boleh** karena kelayakan ditentukan saat pengajuan.
12. **Pembulatan tarif per penumpang per segmen ke sen USD** sebelum dijumlah, sesuai PRD bagian 8 langkah 1.
13. **`infant_gt_adult` juga menonaktifkan "minimal 1 dewasa"** karena keduanya cek komposisi yang sama.

### 16.2 Ketidakjelasan di PRD yang ditemukan saat menulis
- **Faktor hari >= 30 tidak terjangkau.** Dengan harga statis (acuan = `seed_base_date`) dan jendela seed 30 hari, selisih hari hanya 0-29. Tingkat 9000 bp (>= 60 hari) dan 10000 bp (30-59 hari) tidak pernah terpakai. Contoh di PRD (faktor 1,00) tidak dapat muncul pada data seed. Perlu memperluas jendela, mengubah tabel faktor, atau menerimanya.
- **Jendela jadwal tidak bergeser** dengan jam sistem: `schedule_until` tetap `seed_base_date + 29`, meski `clock.now()` dimajukan melewatinya (hasil menjadi kosong).
- **Bug `infant_gt_adult`** menyentuh validasi database yang kini tidak ada `CHECK`. Perilaku akhirnya (pesanan dengan bayi > dewasa) hanya dibatasi aplikasi, sesuai keputusan PRD 19 nomor 13.

### 16.3 Keputusan PRD bagian 19 dan di mana diterapkan

| # PRD 19 | Keputusan | Bagian dokumen ini |
|---|---|---|
| 1 | Pajak gabungan sekali, fungsi harga tunggal | 5.2, 5.4 contoh 2 |
| 2 | `quoted_total` dan `itineraries` | 5.5, 6.1, 6.2 |
| 3 | `seed_base_date` wajib dan disimpan di `qa_settings` | 2, 11.4 |
| 4 | Cookie epoch lama di endpoint publik = tidak ada | 10.1 |
| 5 | Parameter seed PRD bagian 10 | 3 |
| 6 | `hold_expires_at <= sekarang` = kedaluwarsa | 6.2, 7.2, 8.5, 8.7 |
| 7 | `EXPIRED` memberi `HOLD_EXPIRED` | 7.2, 6.5 |
| 8 | Tanpa `version`, kunci baris pesimistik | 8.1 |
| 9 | `clock.now()` tanpa `app_now()` | 2 |
| 10 | Reset tidak mengubah chaos | 11.1, 11.4 |
| 11 | `QA_MODE` di production hanya peringatan | 11.5 |
| 12 | `actor_type` selalu diisi | 8.7 (sapuan), 7.2 |
| 13 | Tanpa `CHECK` komposisi di database | 6.4, 16.2 |
| 14 | Efek `return_before_depart` | 4.2, 11.2 |
| 15 | `localePrefix: 'never'` | ARCHITECTURE 4 |
| 16 | `exp` sesi memakai `clock.now()` | 10.1 |
| 17 | `npm run dev` migrasi dan seed otomatis | 2 |
| 18 | Reset tak membangkitkan ulang referensi | 11.4 |
| 19 | `guest_id` tanpa tanda tangan | 10.3 |
| 22 | Sequence `ticket_number_seq` | 7.2 |
| 23 | Tanpa cache memori | 1, 4.9 |
| 25 | Pesanan milik orang lain = 404 | 10.2 |
| 26 | `isBugActive(id)`, `session_epoch`, `openapi.yaml` | 8.9, 10.1, ARCHITECTURE 4 |
| 27 | `EMAIL_TAKEN`, menit 1-10080, kolom refund dikosongkan | 10.1, 11.3, 9.2 |
| 28 | Batas laju login 5, pencarian 60, lookup 10 | 10.5 |
| 29 | `lockKey(scope, id)` | 8.1 |
