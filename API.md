# API.md

Kontrak REST API Flight Ticket Sandbox. Mengikuti [PRD.md](PRD.md) versi 4 (bagian 7, 8, 14.4, 14.6, dan 19). Skema data ada di [DATABASE.md](DATABASE.md). API ini dipakai oleh UI dan untuk latihan pengujian API, bukan API publik untuk pihak ketiga. Spesifikasi mesin (OpenAPI) ada di berkas `openapi.yaml` di akar repo dan dilayani di `/api/v1/openapi.json`.

## 1. Konvensi

| Hal | Aturan |
|---|---|
| Base URL | `/api/v1` |
| Format | JSON, `Content-Type: application/json`, UTF-8 |
| Waktu | ISO 8601 UTC, mis. `2026-12-10T08:30:00Z`. Tanggal: `YYYY-MM-DD` |
| Uang | Objek `Money`: `{ "amount": 253645, "currency": "USD" }`. `amount` bilangan bulat dalam satuan terkecil (IDR dan JPY tanpa desimal, mata uang lain dalam sen) |
| ID | uuid. Kode bandara IATA 3 huruf, maskapai IATA 2 huruf |
| Bahasa pesan | Header `Accept-Language: id` atau `en` (default `id`). Kode error tetap sama |
| Pelacakan | Setiap respons membawa header `X-Request-Id`. Nilainya juga ada di `request_id` pada body error |
| Paginasi | Query `?page=1&page_size=20`. `page_size` default 20, maksimum 100. Respons: `{ "items": [], "page": 1, "page_size": 20, "total": 134 }`. Pencarian penerbangan tidak dipaginasi (maksimal 100 itinerary) |
| Pembatasan laju | Per IP: login 5/menit, `POST /flights/search` 60/menit, `POST /bookings/lookup` 10/menit. Lewat batas: 429 `RATE_LIMITED` dengan header `Retry-After` (detik) |

### Cookie

| Cookie | Fungsi | Atribut |
|---|---|---|
| `session` | JWT sesi login. Berlaku 8 jam. Memuat `session_epoch` | `HttpOnly`, `SameSite=Lax` |
| `booking_access` | Daftar id pesanan yang boleh diakses browser ini (maks 20). Bertanda tangan, memuat `session_epoch`. Berlaku 7 hari | `HttpOnly`, `SameSite=Lax` |
| `guest_id` | uuid acak per browser guest, dipakai untuk menghitung batas pesanan `PENDING`. **Tidak** ditandatangani | `HttpOnly`, `SameSite=Lax` |
| `locale` | Bahasa pilihan (`id` atau `en`). Dibaca UI | `SameSite=Lax` |

`booking_access` ditambah saat guest membuat pesanan (`POST /bookings`) dan saat `POST /bookings/lookup` cocok. `guest_id` dibuat otomatis pada pesanan guest pertama.

**Cookie dengan `session_epoch` lama** (setelah `/qa/reset`): pada endpoint publik diperlakukan sebagai tidak ada, dan respons menghapusnya lewat `Set-Cookie`. Pada endpoint yang butuh login: 401 `UNAUTHENTICATED`. Jadi login, pencarian, lookup, dan pembuatan pesanan tetap berjalan dengan cookie basi.

### Bentuk error

```json
{
  "code": "VALIDATION_FAILED",
  "message": "Email tidak valid",
  "details": { "field": "contact.email", "reason": "invalid_email" },
  "request_id": "0b3f6c9e-6f4e-4a8f-9d2a-1f6d5c6a7b11"
}
```

`details` bergantung pada kode error dan boleh kosong (`{}`). Untuk `VALIDATION_FAILED` berisi `field` (jalur field, mis. `passengers[0].dob`) dan `reason` (kode mesin, mis. `infant_exceeds_adult`).

### Kode error

| HTTP | `code` | Arti |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Input tidak valid |
| 400 | `PASSENGERS_INCOMPLETE` | Kontak atau data penumpang belum lengkap untuk dibayar |
| 401 | `UNAUTHENTICATED` | Belum login, sesi habis, atau `session_epoch` tidak cocok (setelah reset) pada endpoint yang butuh login |
| 403 | `FORBIDDEN` | Peran tidak cukup (mis. bukan admin) |
| 404 | `NOT_FOUND` | Data tidak ada, atau pesanan bukan milik pemanggil (tidak membocorkan keberadaan) |
| 409 | `PRICE_CHANGED` | Total berbeda dari `quoted_total`. `details.new_total` berisi total baru |
| 409 | `SOLD_OUT` | Kursi tidak cukup pada salah satu segmen |
| 409 | `INVALID_STATE` | Aksi tidak diizinkan pada status pesanan saat ini |
| 409 | `TOO_MANY_PENDING` | Sudah ada 3 pesanan `PENDING` |
| 409 | `REFUND_NOT_ALLOWED` | Refund ditolak (penerbangan pertama sudah berangkat) |
| 409 | `EMAIL_TAKEN` | Email sudah terdaftar |
| 410 | `HOLD_EXPIRED` | Hold 15 menit habis |
| 429 | `RATE_LIMITED` | Terlalu banyak permintaan |
| 500 | `INTERNAL_ERROR` | Kesalahan server (termasuk yang dipicu chaos) |

### Chaos dan jam

Jika `QA_MODE=true`, pengaturan chaos berlaku untuk semua endpoint **kecuali** `/qa/*`, `/auth/*`, dan `/health`: menambah latensi `latency_ms`, dan membalas 500 `INTERNAL_ERROR` secara acak dengan peluang `error_rate`. `price_drift_pct` mengubah total yang dihitung ulang di `POST /bookings`: pembuatan pesanan pertama dijawab `PRICE_CHANGED` dengan `new_total` hasil drift, dan pengiriman ulang dengan `quoted_total` sama dengan `new_total` diterima, lalu pesanan memakai total baru itu.

Semua "sekarang" di API adalah jam sistem ditambah offset QA (`time_offset_minutes`): hold, refund, "sudah terbang", harga dinamis, dan masa berlaku sesi.

## 2. Otorisasi

**Pemilik pesanan** adalah pemanggil yang memenuhi salah satu syarat berikut:

1. Login, dan `bookings.user_id` sama dengan id pengguna. Atau
2. Id pesanan ada di cookie `booking_access` (guest, atau siapa pun yang berhasil `POST /bookings/lookup`).

Pesanan yang bukan milik pemanggil dijawab **404 `NOT_FOUND`** (bukan 403) agar keberadaan id tidak bocor. Endpoint `/admin/*` dijawab **403** untuk non-admin dan 401 jika belum login.

| Endpoint | Akses |
|---|---|
| `GET /airports`, `POST /flights/search`, `POST /flights/quote`, `POST /bookings/lookup`, `POST /auth/*`, `GET /health` | Publik |
| `POST /bookings` | Publik atau user. Guest mendapat `booking_access` dan `guest_id` |
| `GET /bookings/{id}`, `PUT .../passengers`, `GET .../payment-options`, `POST .../pay`, `POST .../cancel`, `POST .../refund-request`, `GET .../ticket` | Pemilik pesanan |
| `GET/PATCH /me`, `GET /me/bookings` | Login (user atau admin) |
| `/admin/*` | Admin |
| `/qa/*` | Admin dan `QA_MODE=true`. Jika `QA_MODE=false`: 404 untuk semua |

## 3. Bentuk objek bersama

### Harga (`Price`)

Setiap baris dikonversi ke mata uang pesanan dan dibulatkan sendiri. `rounding` adalah selisih agar jumlah baris sama dengan `total` (PRD bagian 8 nomor 9). `rounding.amount` bisa negatif atau nol.

```json
{
  "fare_subtotal": { "amount": 223872, "currency": "USD" },
  "tax":           { "amount": 22387,  "currency": "USD" },
  "service_fee":   { "amount": 1200,   "currency": "USD" },
  "platform_fee":  { "amount": 6186,   "currency": "USD" },
  "rounding":      { "amount": 0,      "currency": "USD" },
  "total":         { "amount": 253645, "currency": "USD" }
}
```

### Segmen dalam pesanan

```json
{
  "position": 2,
  "trip": "outbound",
  "seats": 2,
  "layover_min": 144,
  "flight": {
    "id": "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18",
    "flight_no": "SQ322",
    "airline": { "iata": "SQ", "name": "Singapore Airlines" },
    "origin": { "iata": "SIN", "city": "Singapore", "tz": "Asia/Singapore" },
    "destination": { "iata": "LHR", "city": "London", "tz": "Europe/London" },
    "depart_at": "2026-12-10T05:30:00Z",
    "arrive_at": "2026-12-10T19:33:00Z",
    "cabin": "economy",
    "baggage_kg": 20
  }
}
```

`position` 1 sampai 6 menurut urutan di seluruh pesanan. `trip` adalah `outbound` atau `return`. `layover_min` adalah lama transit sejak segmen sebelumnya pada trip yang sama, dan `null` untuk segmen pertama tiap trip.

### Pesanan (`Booking`)

Dipakai oleh `POST /bookings`, `GET /bookings/{id}`, dan sebagian besar respons aksi. Contoh: dua dewasa, CGK ke LHR dengan satu transit di SIN, mata uang USD.

```json
{
  "id": "7c1e4f20-3b52-4a8e-8f0d-0a9d1c7a21aa",
  "pnr": "QA7K2M",
  "status": "PENDING",
  "trip_type": "one_way",
  "hold_expires_at": "2026-11-26T10:15:00Z",
  "currency": "USD",
  "fx_rate": "1.00000000",
  "passenger_counts": { "adult": 2, "child": 0, "infant": 0 },
  "is_international": true,
  "segments": [
    {
      "position": 1, "trip": "outbound", "seats": 2, "layover_min": null,
      "flight": {
        "id": "d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10",
        "flight_no": "GA826",
        "airline": { "iata": "GA", "name": "Garuda Indonesia" },
        "origin": { "iata": "CGK", "city": "Jakarta", "tz": "Asia/Jakarta" },
        "destination": { "iata": "SIN", "city": "Singapore", "tz": "Asia/Singapore" },
        "depart_at": "2026-12-10T01:30:00Z",
        "arrive_at": "2026-12-10T03:06:00Z",
        "cabin": "economy",
        "baggage_kg": 20
      }
    },
    { "position": 2, "trip": "outbound", "seats": 2, "layover_min": 144, "flight": { "...": "lihat contoh segmen di atas (SQ322)" } }
  ],
  "contact": null,
  "passengers": [],
  "price": {
    "fare_subtotal": { "amount": 223872, "currency": "USD" },
    "tax":           { "amount": 22387,  "currency": "USD" },
    "service_fee":   { "amount": 1200,   "currency": "USD" },
    "platform_fee":  { "amount": 6186,   "currency": "USD" },
    "rounding":      { "amount": 0,      "currency": "USD" },
    "total":         { "amount": 253645, "currency": "USD" }
  },
  "payment": null,
  "refund": null,
  "has_departed": false,
  "created_at": "2026-11-26T10:00:00Z"
}
```

Penjelasan field:

- `trip_type`: `one_way` atau `round_trip`.
- `price.total`: total pesanan terkunci, **belum** termasuk biaya metode pembayaran. Biaya metode tampil di `payment` setelah dibayar dan di `payment-options` sebelum dibayar.
- `contact`: `{ "email", "phone" }` atau `null` sebelum diisi.
- `passengers`: kosong sebelum diisi. Setelah diisi, tiap elemen `{ "position", "type", "first_name", "last_name", "dob", "nationality", "passport_masked", "ticket_number" }`. `passport_masked` hanya berisi empat digit terakhir (mis. `"****4567"`), atau `null` untuk rute domestik. Nomor paspor lengkap tidak pernah dikembalikan. `ticket_number` berisi `null` sebelum dibayar.
- `payment`: `null` sebelum dibayar, lalu `{ "method", "status", "amount", "surcharge_amount", "paid_at", "refund_percent", "refund_amount", "refunded_at" }`. `amount` dan `surcharge_amount` berbentuk `Money`. Field refund bernilai `null` sampai ada pengajuan.
- `refund`: `null` kecuali ada pengajuan (`REFUND_REQUESTED` atau `REFUNDED`), lalu `{ "reason", "requested_at", "percent", "amount" }`. Setelah refund ditolak, `refund` kembali `null` dan alasan penolakan tampil di `refund_decision_reason` (string, `null` bila tidak ada; dikosongkan lagi oleh pengajuan refund baru).
- `has_departed`: `true` jika segmen pertama sudah berangkat. Dihitung dari jadwal dan jam sistem, bukan status.

### Itinerary pada hasil pencarian

```json
{
  "flight_ids": ["d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10", "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18"],
  "stops": 1,
  "segments": [ { "flight_id": "...", "flight_no": "GA826", "airline": {}, "origin": {}, "destination": {}, "depart_at": "...", "arrive_at": "...", "duration_min": 96, "cabin": "economy", "baggage_kg": 20, "seats_left": null } ],
  "layovers": [ { "airport": { "iata": "SIN", "city": "Singapore" }, "duration_min": 144 } ],
  "total_duration_min": 1083,
  "baggage_kg": 20,
  "seats_left": null,
  "price_from": { "amount": 247459, "currency": "USD" }
}
```

Lihat 4.2 untuk arti tiap field.

## 4. Endpoint

### 4.1 GET `/airports?q=`

Publik. Autocomplete berdasarkan kode IATA, kota, atau nama.

**Validasi:** `q` minimal 2 karakter. Hasil maksimal 10.

```json
{
  "items": [
    { "iata": "CGK", "name": "Soekarno-Hatta International", "city": "Jakarta", "country": "ID" }
  ]
}
```

**Error:** 400 `VALIDATION_FAILED` jika `q` kurang dari 2 karakter.

### 4.2 POST `/flights/search`

Publik. Mencari itinerary **satu arah** per panggilan: penerbangan langsung dan transit (0 sampai 2 persinggahan). Untuk round-trip, UI memanggil dua kali: pertama untuk arah pergi, lalu arah pulang setelah itinerary pergi dipilih (FR-S5).

**Request (arah pergi)**

```json
{
  "from": "CGK",
  "to": "LHR",
  "date": "2026-12-10",
  "passengers": { "adult": 2, "child": 0, "infant": 0 },
  "cabin": "economy",
  "currency": "USD",
  "leg": "outbound",
  "filters": {
    "max_stops": 1,
    "max_price": 400000,
    "airlines": ["GA", "SQ"],
    "depart_between": ["00:00", "12:00"],
    "baggage": true
  },
  "sort": "cheapest"
}
```

**Request (arah pulang)** memakai asal dan tujuan yang dibalik, tanggal pulang, `"leg": "return"`, dan `outbound_itinerary` (urutan id penerbangan itinerary pergi yang sudah dipilih):

```json
{
  "from": "LHR",
  "to": "CGK",
  "date": "2026-12-20",
  "passengers": { "adult": 2, "child": 0, "infant": 0 },
  "cabin": "economy",
  "currency": "USD",
  "leg": "return",
  "outbound_itinerary": ["d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10", "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18"],
  "sort": "cheapest"
}
```

**Validasi**

| Field | Aturan |
|---|---|
| `from`, `to` | Kode IATA yang ada. `from` tidak sama dengan `to` |
| `date` | Format tanggal. Tidak boleh sebelum hari ini menurut jam sistem pada zona waktu bandara asal |
| `passengers` | Minimal 1 dewasa. `infant` tidak lebih dari `adult`. `adult + child + infant` antara 1 dan 9 |
| `cabin` | `economy`, `premium`, atau `business` |
| `currency` | IDR, USD, EUR, JPY, SGD, MYR, AUD, GBP |
| `leg` | `outbound` (default) atau `return` |
| `outbound_itinerary` | Wajib jika `leg = return`. Itinerary pulang hanya yang penerbangan pertamanya berangkat minimal 2 jam setelah segmen terakhir itinerary pergi tiba (dibandingkan dalam UTC) |
| `filters.max_stops` | 0, 1, atau 2 |
| `filters.max_price` | Bilangan bulat dalam satuan terkecil `currency`, dibandingkan dengan `price_from` |
| `filters.depart_between` | Dua jam `HH:MM` pada zona waktu bandara asal, untuk keberangkatan pertama |
| `sort` | `cheapest`, `fastest` (durasi total), atau `earliest`. Tie-break: harga, lalu jam berangkat, lalu id segmen pertama |

**Aturan transit (FR-S12)**: itinerary dihitung saat pencarian dari penerbangan langsung. Persinggahan hanya di bandara hub dan tidak pindah bandara. Lama transit 60 sampai 480 menit (UTC). Kabin sama di semua segmen. Bandara tidak berulang dalam satu itinerary. Durasi total (berangkat pertama sampai tiba terakhir) maksimal 36 jam. Hasil dibatasi 100 itinerary setelah filter dan sortir, dan itinerary langsung tidak tersingkir oleh itinerary transit selama filter mengizinkan keduanya.

**Respons 200**

```json
{
  "items": [
    {
      "flight_ids": ["d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10", "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18"],
      "stops": 1,
      "segments": [
        {
          "flight_id": "d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10",
          "flight_no": "GA826",
          "airline": { "iata": "GA", "name": "Garuda Indonesia" },
          "origin": { "iata": "CGK", "city": "Jakarta", "tz": "Asia/Jakarta" },
          "destination": { "iata": "SIN", "city": "Singapore", "tz": "Asia/Singapore" },
          "depart_at": "2026-12-10T01:30:00Z",
          "arrive_at": "2026-12-10T03:06:00Z",
          "duration_min": 96,
          "cabin": "economy",
          "baggage_kg": 20,
          "seats_left": null
        },
        {
          "flight_id": "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18",
          "flight_no": "SQ322",
          "airline": { "iata": "SQ", "name": "Singapore Airlines" },
          "origin": { "iata": "SIN", "city": "Singapore", "tz": "Asia/Singapore" },
          "destination": { "iata": "LHR", "city": "London", "tz": "Europe/London" },
          "depart_at": "2026-12-10T05:30:00Z",
          "arrive_at": "2026-12-10T19:33:00Z",
          "duration_min": 843,
          "cabin": "economy",
          "baggage_kg": 20,
          "seats_left": null
        }
      ],
      "layovers": [ { "airport": { "iata": "SIN", "city": "Singapore" }, "duration_min": 144 } ],
      "total_duration_min": 1083,
      "baggage_kg": 20,
      "seats_left": null,
      "price_from": { "amount": 247459, "currency": "USD" }
    }
  ],
  "total": 1,
  "schedule_from": "2026-11-26",
  "schedule_until": "2026-12-25"
}
```

- `flight_ids` adalah id baris `flights` untuk kabin yang diminta, berurutan. Id inilah yang dikirim ke `quote` dan `POST /bookings`.
- `price_from` = (subtotal tarif + pajak + biaya layanan) untuk seluruh penumpang pada itinerary itu, dikonversi dan dibulatkan. Hanya informasi: **belum termasuk biaya platform dan biaya metode pembayaran**. Total yang mengikat dihitung oleh `quote`.
- `baggage_kg` adalah nilai terkecil antar segmen. `seats_left` pada itinerary adalah nilai terkecil antar segmen dan hanya berisi angka bila 5 atau kurang, selain itu `null`. Aturan sama untuk `seats_left` di tiap segmen (FR-S4).
- `schedule_from` dan `schedule_until` adalah tanggal pertama dan terakhir yang punya jadwal seed (jendela 30 tanggal, `SEED_BASE_DATE` sampai +29). Jika `total` 0 dan `date` di luar jendela, UI menampilkan "Jadwal tersedia dari ... sampai ...". Jika `date` dalam jendela, UI menampilkan pesan kosong biasa (FR-S10).
- Itinerary yang salah satu segmennya kursinya kurang dari `adult + child` tidak muncul (FR-S9).
- Faktor hari-sebelum-berangkat memakai tanggal acuan statis `SEED_BASE_DATE`, atau jam sistem jika `DYNAMIC_PRICING=true`.

**Error:** 400 `VALIDATION_FAILED` (`details.reason` antara lain `same_airport`, `date_in_past`, `no_adult`, `infant_exceeds_adult`, `too_many_passengers`, `return_too_early`, `unknown_outbound`), 404 `NOT_FOUND` jika bandara tidak ada atau id di `outbound_itinerary` tidak ada, 429 `RATE_LIMITED`.

### 4.3 POST `/flights/quote`

Publik. Menghitung ringkasan harga yang mengikat untuk itinerary terpilih. Server menghitung dari id penerbangan, bukan dari angka kiriman klien. Tidak membuat pesanan dan tidak menahan kursi.

**Request**

```json
{
  "itineraries": [
    { "trip": "outbound", "flight_ids": ["d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10", "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18"] }
  ],
  "passengers": { "adult": 2, "child": 0, "infant": 0 },
  "currency": "USD"
}
```

Round-trip memuat dua elemen: `outbound` lalu `return`. Kabin ditentukan oleh baris penerbangan yang dipilih.

**Validasi:** komposisi penumpang sama dengan pencarian. Tiap `trip` memuat 1 sampai 3 id berurutan. Rantai harus sah: bandara tujuan tiap segmen sama dengan bandara asal berikutnya, persinggahan di hub, lama transit 60 sampai 480 menit, kabin sama, bandara tidak berulang, durasi total maksimal 36 jam. Untuk round-trip, penerbangan pertama itinerary pulang berangkat minimal 2 jam setelah segmen terakhir itinerary pergi tiba. Pesanan maksimal 6 segmen.

**Respons 200** (dua dewasa, GA826 + SQ322, USD, tanggal acuan 2026-11-26, keberangkatan 2026-12-10 sehingga faktor hari 1,10)

```json
{
  "currency": "USD",
  "fx_rate": "1.00000000",
  "passenger_counts": { "adult": 2, "child": 0, "infant": 0 },
  "is_international": true,
  "price": {
    "fare_subtotal": { "amount": 223872, "currency": "USD" },
    "tax":           { "amount": 22387,  "currency": "USD" },
    "service_fee":   { "amount": 1200,   "currency": "USD" },
    "platform_fee":  { "amount": 6186,   "currency": "USD" },
    "rounding":      { "amount": 0,      "currency": "USD" },
    "total":         { "amount": 253645, "currency": "USD" }
  },
  "total": { "amount": 253645, "currency": "USD" }
}
```

Perhitungan contoh (USD sen): tarif segmen 1 per dewasa = round(11040 x 1,10) = 12144. Tarif segmen 2 per dewasa = round(90720 x 1,10) = 99792. Subtotal tarif dua dewasa = 2 x (12144 + 99792) = 223872. Pajak = round(10% x 223872) = 22387 (sekali untuk seluruh pesanan). Biaya layanan = 300 x 2 dewasa x 2 segmen = 1200. Biaya platform = max(round(2,5% x (223872 + 22387 + 1200)), 200) = max(6186, 200) = 6186. Total = 223872 + 22387 + 1200 + 6186 = 253645.

`total` inilah yang dikirim klien sebagai `quoted_total` pada `POST /bookings`.

**Error:** 400 `VALIDATION_FAILED` (`details.reason` antara lain `broken_chain`, `not_hub`, `layover_too_short`, `layover_too_long`, `cabin_mismatch`, `repeated_airport`, `duration_exceeded`, `too_many_segments`, `return_too_early`, `invalid_passengers`), 404 `NOT_FOUND` (id penerbangan tidak ada), 409 `SOLD_OUT` (kursi tidak cukup pada salah satu segmen).

### 4.4 POST `/bookings`

Publik atau user. Membuat pesanan `PENDING` dan menahan kursi 15 menit (FR-B1).

**Request**

```json
{
  "itineraries": [
    { "trip": "outbound", "flight_ids": ["d2a7e0aa-5b1c-4f6e-9a7b-3c8e6b2d4f10", "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18"] }
  ],
  "passengers": { "adult": 2, "child": 0, "infant": 0 },
  "currency": "USD",
  "quoted_total": { "amount": 253645, "currency": "USD" }
}
```

Klien tidak mengirim harga per penerbangan. `quoted_total` adalah `total` dari respons `quote`. Kontak dan data penumpang diisi kemudian lewat `PUT /bookings/{id}/passengers`.

**Langkah di server (satu transaksi)**

1. Ambil kunci per pemilik (user atau `guest_id`). Sapu hold kedaluwarsa. Hitung pesanan `PENDING` milik pemanggil. Jika sudah 3: `TOO_MANY_PENDING`.
2. Validasi struktur itinerary dan komposisi penumpang (sama seperti `quote`).
3. Hitung ulang total dengan fungsi harga yang sama dengan `quote`. Jika berbeda dari `quoted_total.amount` (mata uang sama): `PRICE_CHANGED` dengan `details.new_total`.
4. Tahan kursi per segmen secara atomik, berurutan menurut id penerbangan. Jika satu segmen gagal, seluruh pesanan gagal dan tidak ada kursi yang tertahan: `SOLD_OUT`.
5. Kunci kurs, simpan rincian harga, buat PNR, set `hold_expires_at` = sekarang + 15 menit.
6. Guest: set cookie `guest_id` (jika belum ada) dan tambahkan id ke `booking_access`.

**Respons 201:** objek `Booking` (status `PENDING`, `contact` null, `passengers` kosong, `payment` null).

**Error**

| Kode | Keadaan | `details` |
|---|---|---|
| 400 `VALIDATION_FAILED` | Input tidak valid | `field`, `reason` (sama dengan `quote`) |
| 404 `NOT_FOUND` | Penerbangan tidak ada | |
| 409 `PRICE_CHANGED` | Total hasil hitung server berbeda dari `quoted_total` (mis. karena chaos atau jam dinamis) | `new_total` (`Money`), `quoted_total` (`Money`). Klien menampilkan total baru untuk disetujui, lalu mengirim ulang dengan `quoted_total` baru |
| 409 `SOLD_OUT` | Kursi tidak cukup pada salah satu segmen | `flight_id`, `seats_left`, `needed` |
| 409 `TOO_MANY_PENDING` | Sudah 3 pesanan `PENDING` | `limit: 3` |

### 4.5 GET `/bookings/{id}`

Pemilik pesanan. Mengembalikan objek `Booking`.

Sebelum menjawab, server menyapu hold untuk pesanan ini. Jika pesanan `PENDING` dan `hold_expires_at` sudah lewat atau sama dengan sekarang, status diubah ke `EXPIRED` (kursi semua segmen kembali) dan respons tetap **200** dengan `"status": "EXPIRED"`. UI memakainya untuk halaman hold habis (FR-U4).

**Error:** 401 (pada akun dengan sesi basi), 404 (bukan milik pemanggil atau tidak ada).

### 4.6 PUT `/bookings/{id}/passengers`

Pemilik pesanan. Mengisi atau mengganti seluruh kontak dan data penumpang. Hanya saat `PENDING` dan hold belum habis.

**Request**

```json
{
  "contact": { "email": "tester@example.com", "phone": "+628123456789" },
  "passengers": [
    {
      "type": "adult",
      "first_name": "Budi",
      "last_name": "Santoso",
      "dob": "1990-05-12",
      "nationality": "ID",
      "passport": { "number": "X1234567", "expires": "2030-01-01", "country": "ID" }
    },
    {
      "type": "adult",
      "first_name": "Sari",
      "last_name": "Dewi",
      "dob": "1992-08-03",
      "nationality": "ID",
      "passport": { "number": "X7654321", "expires": "2031-03-15", "country": "ID" }
    }
  ]
}
```

**Validasi (bagian 8 PRD)**

| Field | Aturan |
|---|---|
| `contact.email` | Format valid, maks 254 karakter |
| `contact.phone` | 8 sampai 15 digit, awalan `+` opsional |
| `passengers` | Jumlah dan tipe sama dengan saat pesanan dibuat. Minimal 1 dewasa, bayi tidak lebih dari dewasa, total tidak lebih dari 9 |
| `first_name`, `last_name` | 1 sampai 50 karakter. Huruf latin, spasi, apostrof, tanda hubung. Tanpa angka |
| `dob` | Tidak di masa depan. Dewasa minimal 12 tahun, anak 2 sampai 11 tahun, bayi di bawah 2 tahun, pada tanggal keberangkatan **segmen terakhir pesanan** |
| `nationality` | Kode negara 2 huruf |
| `passport` | Wajib jika `is_international`. Nomor 6 sampai 9 karakter alfanumerik. Berlaku minimal 6 bulan setelah tanggal tiba terakhir. Boleh dihilangkan untuk rute domestik |

**Respons 200:** objek `Booking` dengan `contact` dan `passengers` terisi (paspor dimasking).

**Error:** 400 `VALIDATION_FAILED` (`field` berisi jalur, mis. `passengers[1].dob`), 404, 409 `INVALID_STATE` (status bukan `PENDING` dan bukan `EXPIRED`), 410 `HOLD_EXPIRED`.

### 4.7 GET `/bookings/{id}/payment-options`

Pemilik pesanan. Mengembalikan metode pembayaran, biaya tambahan, dan total bayar tiap metode untuk pesanan ini (FR-P8). Hanya untuk pesanan `PENDING` dengan hold aktif.

Biaya tambahan dihitung dari `T0` (total pesanan sebelum biaya metode, dalam USD sen): `platform_balance` 0, `card` 2,9%, `ewallet` 1,5%, `bank_transfer` USD 1,00 tetap. Total bayar = konversi (`T0` + biaya metode) dengan kurs terkunci, dibulatkan sekali. `surcharge` = total bayar dikurangi `price.total` pesanan.

**Respons 200** (pesanan contoh, `T0` = 253645 sen USD, mata uang USD)

```json
{
  "booking_id": "7c1e4f20-3b52-4a8e-8f0d-0a9d1c7a21aa",
  "currency": "USD",
  "booking_total": { "amount": 253645, "currency": "USD" },
  "options": [
    { "method": "platform_balance", "name": "Saldo Platform", "surcharge": { "amount": 0,    "currency": "USD" }, "total_to_pay": { "amount": 253645, "currency": "USD" }, "default": true },
    { "method": "card",             "name": "Kartu",          "surcharge": { "amount": 7356, "currency": "USD" }, "total_to_pay": { "amount": 261001, "currency": "USD" }, "default": false },
    { "method": "bank_transfer",    "name": "Transfer bank",  "surcharge": { "amount": 100,  "currency": "USD" }, "total_to_pay": { "amount": 253745, "currency": "USD" }, "default": false },
    { "method": "ewallet",          "name": "E-wallet",       "surcharge": { "amount": 3805, "currency": "USD" }, "total_to_pay": { "amount": 257450, "currency": "USD" }, "default": false }
  ]
}
```

Hitungan: kartu = round(2,9% x 253645) = round(7355,705) = 7356. E-wallet = round(1,5% x 253645) = round(3804,675) = 3805. Transfer bank = 100.

**Error:** 404, 409 `INVALID_STATE` (status bukan `PENDING` dan bukan `EXPIRED`), 410 `HOLD_EXPIRED`.

### 4.8 POST `/bookings/{id}/pay`

Pemilik pesanan. Ini tombol "Bayar sekarang": pesanan dianggap lunas begitu dipanggil. Pembayaran hanya simulasi dan Saldo Platform tidak punya batas saldo.

**Request**

```json
{ "method": "card" }
```

`method` wajib, salah satu dari `platform_balance`, `card`, `bank_transfer`, `ewallet`. Nilai lain: 400 `VALIDATION_FAILED` (`details.reason = "invalid_method"`).

**Syarat:** status `PENDING`, hold belum habis, kontak dan semua penumpang lengkap dan valid.

**Dalam satu transaksi** (dengan kunci baris pesanan): buat satu baris pembayaran (`paid`, `method`, `amount` total bayar, `surcharge_amount`), ubah status ke `TICKETED`, buat nomor tiket 13 digit per penumpang, catat riwayat status.

**Respons 200:** objek `Booking` dengan `status: "TICKETED"`, `payment` terisi, dan `ticket_number` pada tiap penumpang.

```json
{
  "id": "7c1e4f20-3b52-4a8e-8f0d-0a9d1c7a21aa",
  "pnr": "QA7K2M",
  "status": "TICKETED",
  "payment": {
    "method": "card",
    "status": "paid",
    "amount": { "amount": 261001, "currency": "USD" },
    "surcharge_amount": { "amount": 7356, "currency": "USD" },
    "paid_at": "2026-11-26T10:05:12Z",
    "refund_percent": null,
    "refund_amount": null,
    "refunded_at": null
  }
}
```

(Respons lengkap berbentuk `Booking`. Contoh di atas hanya memperlihatkan field yang berubah.)

**Idempoten:** jika pesanan sudah `TICKETED`, endpoint membalas **200 dengan pembayaran yang sudah ada** dan tidak membuat pembayaran kedua. `method` pada panggilan berikutnya diabaikan (FR-P5). Dua panggilan serentak juga menghasilkan tepat satu pembayaran, dan kedua respons 200 dengan pembayaran yang sama (FR-X2).

**Error**

| Kode | Keadaan |
|---|---|
| 400 `VALIDATION_FAILED` | `method` tidak valid atau tidak ada |
| 400 `PASSENGERS_INCOMPLETE` | Kontak atau data penumpang belum lengkap. `details.missing` berisi daftar bagian yang kurang |
| 404 | Bukan milik pemanggil |
| 409 `INVALID_STATE` | Status bukan `PENDING` atau `TICKETED` (mis. `CANCELLED`, `REFUND_REQUESTED`, `REFUNDED`) |
| 410 `HOLD_EXPIRED` | Hold habis atau pesanan sudah `EXPIRED`. Pesanan menjadi `EXPIRED` dan kursi kembali |

### 4.9 POST `/bookings/{id}/cancel`

Pemilik pesanan. Tanpa body. Hanya untuk `PENDING` (FR-B9). Status menjadi `CANCELLED` dan kursi semua segmen dikembalikan tepat sekali.

**Respons 200:** objek `Booking` (`status: "CANCELLED"`).

**Error:** 404, 409 `INVALID_STATE` (bukan `PENDING`, termasuk jika `POST /pay` serentak menang), 410 `HOLD_EXPIRED` (hold sudah habis, pesanan sudah `EXPIRED`).

### 4.10 POST `/bookings/{id}/refund-request`

Pemilik pesanan. Hanya untuk `TICKETED`.

**Request**

```json
{ "reason": "Perjalanan dibatalkan" }
```

`reason` wajib, 1 sampai 500 karakter.

**Persentase dan nominal** dihitung saat pengajuan dan disimpan (FR-R2, FR-R3):

| Waktu pengajuan | Persentase |
|---|---|
| Lebih dari 24 jam sebelum keberangkatan segmen pertama | 100% |
| 24 jam atau kurang, segmen pertama belum berangkat | 50% |
| Segmen pertama sudah berangkat | Ditolak (`REFUND_NOT_ALLOWED`) |

Nominal = `price.total` pesanan (termasuk biaya platform, **tidak** termasuk biaya metode pembayaran) x persentase, dibulatkan setengah ke atas di satuan terkecil. **Biaya metode pembayaran tidak dikembalikan.** Status menjadi `REFUND_REQUESTED`.

**Respons 200:** objek `Booking` dengan `status: "REFUND_REQUESTED"`, `refund` terisi, dan `payment.refund_percent` dan `payment.refund_amount` terisi.

```json
{
  "status": "REFUND_REQUESTED",
  "refund": {
    "reason": "Perjalanan dibatalkan",
    "requested_at": "2026-11-26T11:00:00Z",
    "percent": 100,
    "amount": { "amount": 253645, "currency": "USD" }
  }
}
```

Contoh ini untuk pesanan yang dibayar dengan `card` (total bayar 261001): nominal refund 253645, biaya kartu 7356 tidak dikembalikan.

**Error:** 400 `VALIDATION_FAILED` (alasan kosong atau lebih dari 500 karakter), 404, 409 `INVALID_STATE` (bukan `TICKETED`), 409 `REFUND_NOT_ALLOWED`.

### 4.11 GET `/bookings/{id}/ticket`

Pemilik pesanan. Hanya untuk `TICKETED` dan `REFUND_REQUESTED` (FR-T1). Mengembalikan data e-ticket dalam JSON. Tampilan HTML, watermark "TEST ONLY", dan CSS cetak dirender oleh halaman `/booking/[id]/ticket`.

```json
{
  "pnr": "QA7K2M",
  "status": "TICKETED",
  "watermark": "TEST ONLY",
  "has_departed": false,
  "passengers": [
    { "name": "Budi Santoso", "type": "adult", "ticket_number": "9990000000001", "passport_masked": "****4567" },
    { "name": "Sari Dewi", "type": "adult", "ticket_number": "9990000000002", "passport_masked": "****4321" }
  ],
  "segments": [ ],
  "price": { "fare_subtotal": {}, "tax": {}, "service_fee": {}, "platform_fee": {}, "rounding": {}, "total": {} },
  "payment_method": "card",
  "surcharge_amount": { "amount": 7356, "currency": "USD" },
  "total_paid": { "amount": 261001, "currency": "USD" }
}
```

`segments` berbentuk sama dengan pada `Booking` (termasuk `layover_min`). Paspor selalu dimasking (FR-T4).

**Error:** 404, 409 `INVALID_STATE` (status lain, termasuk `PENDING`, `EXPIRED`, `CANCELLED`, `REFUNDED`).

### 4.12 POST `/bookings/lookup`

Publik. Mengakses pesanan lewat PNR dan email kontak.

**Request**

```json
{ "pnr": "QA7K2M", "email": "tester@example.com" }
```

**Respons 200 jika cocok:** objek `Booking`. Header `Set-Cookie` menambahkan id pesanan ke `booking_access`. Setelah itu browser punya hak pemilik atas pesanan itu: lihat, bayar, batal, tiket, ajukan refund (FR-A1).

**Jika tidak cocok** (PNR tidak ada, email salah, atau pesanan belum punya kontak): selalu **404 `NOT_FOUND`** dengan pesan generik "Pesanan tidak ditemukan". Pesan dan waktu respons tidak membedakan PNR yang ada dari yang tidak ada.

**Validasi:** `pnr` 6 karakter alfanumerik (tidak peka huruf besar/kecil), `email` format valid. Salah format: 400 `VALIDATION_FAILED`. Dibatasi 10 permintaan per menit per IP (429 `RATE_LIMITED`).

### 4.13 Autentikasi

| Method | Path | Body | Respons |
|---|---|---|---|
| POST | `/auth/register` | `{ "email", "password", "name" }` | 201 objek pengguna, set cookie `session` |
| POST | `/auth/login` | `{ "email", "password" }` | 200 objek pengguna, set cookie `session` |
| POST | `/auth/logout` | tanpa body | 204, cookie `session` dihapus |

**Aturan**

- `email` format valid, unik tanpa membedakan huruf besar/kecil. Sudah dipakai: 409 `EMAIL_TAKEN`.
- `password` minimal 8 karakter. `name` 1 sampai 100 karakter. Salah: 400 `VALIDATION_FAILED`.
- Login gagal (email tidak ada atau password salah): 401 `UNAUTHENTICATED` dengan pesan generik. Tidak membedakan kedua penyebab.
- Login dibatasi 5 percobaan per menit per IP: 429 `RATE_LIMITED` dengan `Retry-After` (FR-A6).
- Sesi berlaku 8 jam (FR-A5).

Objek pengguna:

```json
{
  "id": "1d9a5c10-9d3e-4c52-b1f1-7e2f8a0b3c44",
  "email": "user@test.local",
  "name": "Budi",
  "role": "user",
  "locale": "id",
  "currency": "IDR"
}
```

Di luar cakupan: reset password, verifikasi email, kunci akun, login Google, klaim pesanan guest ke akun.

### 4.14 Profil dan riwayat

**GET `/me`** (login): objek pengguna. 401 bila belum login.

**PATCH `/me`** (login): mengubah sebagian dari `{ "name", "locale", "currency" }`. `locale` `id` atau `en`. `currency` salah satu dari delapan mata uang. Respons 200 objek pengguna.

**GET `/me/bookings`** (login): daftar pesanan milik pengguna, terbaru dulu. Query `status` (opsional, salah satu status pesanan), `page`, `page_size`. Respons paginasi dengan `items` ringkas (tanpa daftar penumpang lengkap):

```json
{
  "items": [
    {
      "id": "7c1e4f20-3b52-4a8e-8f0d-0a9d1c7a21aa",
      "pnr": "QA7K2M",
      "status": "TICKETED",
      "trip_type": "one_way",
      "route": "CGK-SIN-LHR",
      "depart_at": "2026-12-10T01:30:00Z",
      "total": { "amount": 253645, "currency": "USD" },
      "has_departed": false,
      "created_at": "2026-11-26T10:00:00Z"
    }
  ],
  "page": 1,
  "page_size": 20,
  "total": 1
}
```

`route` berisi bandara berurutan menurut `position` (tanpa pengulangan). Untuk round-trip, kedua arah dipisah garis miring, mis. `CGK-SIN-LHR/LHR-SIN-CGK`.

### 4.15 Admin

Semua endpoint di bagian ini memerlukan peran `admin`. Non-admin: 403 `FORBIDDEN`. Belum login: 401.

**GET `/admin/bookings`**

Query: `status`, `q` (cari PNR atau email kontak, sebagian cocok), `page`, `page_size`. Urut terbaru dulu (FR-AD1). Respons paginasi seperti `/me/bookings`, ditambah `contact_email` dan `owner` (`"user"` atau `"guest"`).

**GET `/admin/bookings/{id}`**

Respons: objek `Booking` lengkap, ditambah:

```json
{
  "history": [
    { "from_status": null, "to_status": "PENDING", "actor_type": "guest", "reason": null, "created_at": "2026-11-26T10:00:00Z" },
    { "from_status": "PENDING", "to_status": "TICKETED", "actor_type": "guest", "reason": null, "created_at": "2026-11-26T10:05:12Z" }
  ]
}
```

Tidak ada pembatasan kepemilikan untuk admin. 404 jika id tidak ada.

**POST `/admin/bookings/{id}/refund/approve`**

Tanpa body. Hanya untuk `REFUND_REQUESTED`. Status menjadi `REFUNDED`, kursi semua segmen kembali tepat sekali, pembayaran menjadi `refunded` dengan nominal yang sudah tersimpan. Admin tidak dapat mengubah nominal, dan kelayakan tidak dihitung ulang (FR-R5, FR-R6). Aksi dicatat di `audit_logs`. Respons 200 objek `Booking`.

**POST `/admin/bookings/{id}/refund/reject`**

```json
{ "reason": "Tiket sudah dipakai sebagian" }
```

`reason` wajib, 1 sampai 500 karakter. Hanya untuk `REFUND_REQUESTED`. Status kembali `TICKETED`, nominal dan persentase refund dikosongkan (`refund` kembali `null`). Alasan penolakan tersimpan di `refund_decision_reason` pesanan (terlihat oleh pembeli), riwayat status (`history[].reason`), dan `audit_logs`. Respons 200 objek `Booking`.

**Error (keduanya):** 400 `VALIDATION_FAILED` (alasan kosong saat menolak), 404, 409 `INVALID_STATE` (status bukan `REFUND_REQUESTED`, mis. keputusan lain sudah berlaku lebih dulu).

### 4.16 Alat QA

Hanya untuk admin dan `QA_MODE=true`. Jika `QA_MODE=false`, semua `/qa/*` menjawab 404 tanpa memandang peran.

| Method | Path | Fungsi |
|---|---|---|
| POST | `/qa/reset` | Hapus data transaksi dan pengguna non-seed, pulihkan akun seed, kembalikan `seats_left` ke `seats_total`, offset jam ke 0, naikkan `session_epoch`. **Tidak** membangkitkan ulang data referensi dan **tidak** mengubah pengaturan chaos. 204 |
| POST | `/qa/seed` | Menjalankan reset lebih dulu, lalu menghapus dan membangkitkan ulang data referensi (bandara, maskapai, penerbangan, kurs) dari `SEED` dan `SEED_BASE_DATE`. 200 dengan ringkasan |
| POST | `/qa/time/advance` | Majukan jam sistem |
| GET | `/qa/chaos` | Lihat pengaturan chaos |
| PUT | `/qa/chaos` | Atur chaos |
| GET | `/qa/bugs` | Jumlah bug sengaja yang aktif |

Setelah `/qa/reset`, `session_epoch` naik sehingga sesi dan cookie akses lama ditolak (401 pada endpoint yang butuh login, diabaikan pada endpoint publik).

**POST `/qa/seed`** respons 200:

```json
{
  "airports": 300,
  "airlines": 40,
  "flights": 54000,
  "fx_rates": 8,
  "seed_base_date": "2026-11-26",
  "schedule_from": "2026-11-26",
  "schedule_until": "2026-12-25"
}
```

**POST `/qa/time/advance`**

```json
{ "minutes": 20 }
```

`minutes` bilangan bulat 1 sampai 10080. Offset hanya bisa maju dan kembali normal lewat reset. Respons 200:

```json
{ "time_offset_minutes": 20, "now": "2026-11-26T10:20:00Z" }
```

**GET dan PUT `/qa/chaos`**

```json
{ "latency_ms": 1500, "error_rate": 0.1, "price_drift_pct": 3 }
```

| Field | Rentang | Arti |
|---|---|---|
| `latency_ms` | 0 sampai 10000 | Tambahan latensi untuk endpoint terkena chaos |
| `error_rate` | 0 sampai 1 | Peluang 500 acak |
| `price_drift_pct` | -50 sampai 100 | Persentase perubahan total pada perhitungan ulang di `POST /bookings` (satu kali `PRICE_CHANGED`, lalu total baru diterima) |

`PUT` menerima sebagian field dan mengembalikan pengaturan lengkap.

**GET `/qa/bugs`**

```json
{ "active_count": 3 }
```

Hanya jumlah. Nama bug tidak pernah dikembalikan. Bug diatur lewat variabel lingkungan `BUGS` dan butuh restart (FR-Q4).

### 4.17 GET `/health`

Publik, tanpa autentikasi, tidak terkena chaos.

```json
{ "status": "ok" }
```

Jika database tidak terjangkau: 503.

## 5. Status pesanan dan aksi yang diizinkan

Aksi pada status yang tidak diizinkan dijawab `409 INVALID_STATE`, kecuali tertulis lain. `410` berarti `HOLD_EXPIRED`.

| Status | Lihat | Isi penumpang | Opsi bayar | Bayar | Batalkan | Ajukan refund | Tiket | Admin setuju/tolak |
|---|---|---|---|---|---|---|---|---|
| `PENDING` (hold aktif) | ya | ya | ya | ya | ya | tidak | tidak | tidak |
| `EXPIRED` | ya | 410 | 410 | 410 | 410 | tidak | tidak | tidak |
| `TICKETED` | ya | tidak | tidak | 200 (idempoten, tanpa efek) | tidak | ya (kecuali sudah berangkat: `REFUND_NOT_ALLOWED`) | ya | tidak |
| `CANCELLED` | ya | tidak | tidak | tidak | tidak | tidak | tidak | tidak |
| `REFUND_REQUESTED` | ya | tidak | tidak | tidak | tidak | tidak | ya | ya |
| `REFUNDED` | ya | tidak | tidak | tidak | tidak | tidak | tidak | tidak |

Catatan:

- Pesanan `PENDING` yang `hold_expires_at`-nya lebih kecil atau sama dengan sekarang dianggap `EXPIRED`. Aksi pengubah (isi penumpang, opsi bayar, bayar, batalkan) membalas 410 `HOLD_EXPIRED`, dan status disimpan sebagai `EXPIRED`. `GET` tetap 200 dengan status `EXPIRED`.
- Bayar pada pesanan `TICKETED` adalah 200 tanpa efek (FR-P5). Pada status lain selain `PENDING` dan `EXPIRED` hasilnya 409.
- "Sudah terbang" bukan status. Lihat `has_departed`.

## 6. Contoh alur happy path

Dua dewasa, CGK ke LHR dengan satu transit di SIN, satu arah, USD, dibayar dengan kartu. Tanggal acuan seed 2026-11-26, jendela jadwal 2026-11-26 sampai 2026-12-25.

1. **Cari bandara.** `GET /airports?q=jak` memberi CGK. `GET /airports?q=lon` memberi LHR.
2. **Cari itinerary.** `POST /flights/search` dengan `from=CGK`, `to=LHR`, `date=2026-12-10`, dua dewasa, `economy`, `USD`. Pilih itinerary dengan `flight_ids` [GA826, SQ322] (`price_from` 247459, `total_duration_min` 1083, transit di SIN 144 menit).
3. **Ringkasan harga.** `POST /flights/quote` dengan `itineraries` dan penumpang. Respons: `total` 253645 (USD 2.536,45) beserta rincian.
4. **Buat pesanan.** `POST /bookings` dengan `itineraries`, `passengers`, `currency: "USD"`, `quoted_total: { amount: 253645, currency: "USD" }`. Respons 201: `status: "PENDING"`, `hold_expires_at` = 15 menit ke depan, cookie `booking_access` dan `guest_id` terpasang.
5. **Isi data penumpang.** `PUT /bookings/{id}/passengers` dengan kontak dan dua penumpang (paspor wajib karena rute internasional).
6. **Lihat opsi bayar.** `GET /bookings/{id}/payment-options`: Saldo Platform 253645, Kartu 261001, Transfer bank 253745, E-wallet 257450.
7. **Bayar.** `POST /bookings/{id}/pay` dengan `{ "method": "card" }`. Respons 200: `status: "TICKETED"`, `payment.method: "card"`, `payment.amount` 261001, `surcharge_amount` 7356, `ticket_number` terisi.
8. **Lihat e-ticket.** `GET /bookings/{id}/ticket` mengembalikan data tiket. UI menampilkan halaman e-ticket dengan watermark "TEST ONLY".
9. **Lihat dari perangkat lain.** `POST /bookings/lookup` dengan PNR `QA7K2M` dan email kontak memberi akses yang sama.

Variasi:

- **Round-trip:** `search` arah pergi, pilih itinerary, `search` arah pulang dengan `leg: "return"` dan `outbound_itinerary`, lalu `quote` dan `POST /bookings` dengan dua elemen `itineraries`. Pesanan memuat segmen dari kedua arah (maks 6) dan seluruhnya ditahan atau tidak sama sekali.
- **Refund:** `POST /bookings/{id}/refund-request` (status `REFUND_REQUESTED`, persen 100, nominal 253645), lalu admin `POST /admin/bookings/{id}/refund/approve` (status `REFUNDED`, semua kursi kembali, biaya kartu 7356 tidak dikembalikan).

## 7. Contoh alur gagal

**SOLD_OUT.** Segmen kedua hanya punya 1 kursi untuk 2 dewasa.

```
POST /bookings  ->  409
{
  "code": "SOLD_OUT",
  "message": "Kursi tidak cukup",
  "details": { "flight_id": "9e41b7c2-0d83-4c1a-b6a5-5f2e7d9a3c18", "seats_left": 1, "needed": 2 },
  "request_id": "..."
}
```

Kursi segmen pertama tidak berubah (tidak ada kursi yang tertahan).

**PRICE_CHANGED.** `price_drift_pct` = 3 di `/qa/chaos`. Total hasil hitung server = round(253645 x 1,03) = 261254.

```
POST /bookings (quoted_total 253645)  ->  409
{
  "code": "PRICE_CHANGED",
  "message": "Harga berubah",
  "details": {
    "new_total": { "amount": 261254, "currency": "USD" },
    "quoted_total": { "amount": 253645, "currency": "USD" }
  },
  "request_id": "..."
}
```

Klien mengirim ulang dengan `quoted_total` 261254 dan pesanan dibuat dengan total itu.

**HOLD_EXPIRED.** `POST /qa/time/advance {"minutes": 16}` lalu `POST /bookings/{id}/pay`.

```
POST /bookings/{id}/pay  ->  410
{ "code": "HOLD_EXPIRED", "message": "Waktu pesanan habis", "details": {}, "request_id": "..." }
```

`GET /bookings/{id}` sesudahnya 200 dengan `status: "EXPIRED"`, dan kursi semua segmen sudah kembali.

**TOO_MANY_PENDING.** Pengguna atau guest sudah punya 3 pesanan `PENDING`.

```
POST /bookings  ->  409
{ "code": "TOO_MANY_PENDING", "message": "Maksimal 3 pesanan menunggu pembayaran", "details": { "limit": 3 }, "request_id": "..." }
```

**INVALID_STATE (dua tab).** Tab pertama membatalkan pesanan, tab kedua menekan Bayar: 409 `INVALID_STATE`.

## 8. Hal yang belum jelas di PRD (diasumsikan di dokumen ini)

- **Bentuk `leg=return`.** PRD 14.4 menyebut `outbound_arrive_at` atau `outbound_itinerary`. Dokumen ini hanya memakai `outbound_itinerary` (id penerbangan), supaya waktu tiba diambil dari database dan bukan dari klien.
- **Nomor tiket.** Format 13 digit (`999` + 10 digit dari sequence) adalah usulan.
- **Pembulatan di USD.** Tarif per penumpang per segmen dibulatkan ke sen (PRD bagian 8), sedangkan pajak, biaya platform, dan biaya metode dibulatkan setengah ke atas ke sen. Sesuai PRD tetapi contoh hitungan di atas ditulis eksplisit.
- **`price_drift_pct`.** PRD menyebut "satu kali `PRICE_CHANGED`, lalu harga baru diterima". Dokumen ini mengartikannya sebagai: panggilan pertama ditolak dengan `new_total`, pengiriman ulang dengan `quoted_total` sama dengan `new_total` diterima.
- **Alasan penolakan refund.** PRD FR-R6 mengosongkan semua kolom refund saat ditolak. Karena itu alasan penolakan hanya tersimpan di riwayat status dan `audit_logs`, dan tidak tampil di objek `Booking`.
