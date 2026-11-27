# DATABASE.md

Desain database PostgreSQL 16 untuk Flight Ticket Sandbox. Dokumen ini mengikuti [PRD.md](PRD.md) versi 4 (bagian 7, 8, 10, 14.3, dan 19). Kontrak API ada di [API.md](API.md). Cara menjalankan database di komputer lokal ada di [LOCAL_DB.md](LOCAL_DB.md).

## 1. Konvensi

- Primary key bertipe `uuid` dengan default `gen_random_uuid()` (bawaan PostgreSQL 13 ke atas, tidak perlu ekstensi).
- Kolom waktu bertipe `timestamptz` dan disimpan dalam UTC. Hampir semua tabel punya `created_at` dan `updated_at`. Dua tabel log yang hanya ditambah (`booking_status_history`, `audit_logs`) hanya punya `created_at`.
- Uang disimpan sebagai `bigint` dalam satuan terkecil mata uang, bersama kolom `currency char(3)`. Harga dasar penerbangan dan seluruh perhitungan harga memakai **sen USD** sebagai mata uang acuan. Tidak ada `float` atau `numeric` untuk uang. Satu-satunya `numeric` adalah kurs.
- Nama tabel dan kolom memakai `snake_case`, nama tabel jamak.
- Status memakai tipe `enum`.
- Perubahan skema hanya lewat migrasi di `db/migrations/*.sql`. Migrasi berurutan dan tidak diedit setelah dipakai.
- Tidak ada data yang dienkripsi. Data penumpang dan paspor adalah data palsu dan hanya dimasking di tampilan (empat digit terakhir). Lihat [SECURITY.md](SECURITY.md).
- **Waktu adalah parameter.** Tidak ada fungsi SQL untuk "sekarang" versi aplikasi. Aplikasi menghitung `clock.now()` (jam sistem ditambah `qa_settings.time_offset_minutes`) lalu meneruskannya sebagai parameter `$now` ke setiap kueri yang memakai waktu (hold, refund, "sudah terbang", pencarian). Hanya `created_at`, `updated_at` (default `now()`) yang memakai jam sistem asli.
- **Penguncian.** Perubahan status memakai kunci baris pesimistik (`SELECT ... FOR UPDATE`). Tidak ada kolom `version`. Kunci advisory dibuat lewat satu rumus: `lockKey(scope, id) = hashtextextended(scope || ':' || id, 0)`.
- Tidak ada `CHECK` untuk aturan komposisi penumpang (minimal 1 dewasa, bayi tidak lebih dari dewasa, total tidak lebih dari 9). Aturan itu dijaga di aplikasi.

## 2. Diagram relasi

```
users ──< bookings >── payments
  |          |
  |          ├──< passengers
  |          ├──< booking_segments >── flights >── airlines
  |          |                            |
  |          └──< booking_status_history  ├── airports (origin)
  |                                       └── airports (destination)
  └──< audit_logs (actor_id)

fx_rates (kurs tetap)      qa_settings (satu baris)      ticket_number_seq (sequence)
```

Dua belas tabel: `users`, `airports`, `airlines`, `flights`, `bookings`, `booking_segments`, `passengers`, `payments`, `booking_status_history`, `fx_rates`, `audit_logs`, `qa_settings`.

Tabel yang tidak ada: `saved_passengers`, `markup_rules`, `payment_events`.

## 3. Tipe enum, sequence, dan fungsi bantu

```sql
CREATE TYPE user_role       AS ENUM ('user', 'admin');
CREATE TYPE cabin_class     AS ENUM ('economy', 'premium', 'business');
CREATE TYPE booking_status  AS ENUM ('PENDING', 'TICKETED', 'EXPIRED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUNDED');
CREATE TYPE payment_status  AS ENUM ('paid', 'refunded');
CREATE TYPE payment_method  AS ENUM ('platform_balance', 'card', 'bank_transfer', 'ewallet');
CREATE TYPE passenger_type  AS ENUM ('adult', 'child', 'infant');
CREATE TYPE trip_direction  AS ENUM ('outbound', 'return');
CREATE TYPE actor_type      AS ENUM ('system', 'user', 'guest', 'admin');

-- Nomor tiket: '999' + 10 digit (13 digit). Sequence tidak diatur ulang oleh reset.
CREATE SEQUENCE ticket_number_seq START 1;

-- Memperbarui updated_at otomatis
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
```

Kabin `first` tidak ada. Hanya `economy`, `premium`, `business`.

## 4. Skema (DDL)

### 4.1 Pengguna dan pengaturan QA

```sql
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL,
  password_hash  text NOT NULL,                       -- argon2
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  role           user_role NOT NULL DEFAULT 'user',
  locale         text NOT NULL DEFAULT 'id' CHECK (locale IN ('id', 'en')),
  currency       char(3) NOT NULL DEFAULT 'IDR',
  is_seed        boolean NOT NULL DEFAULT false,      -- akun dari seed, dipulihkan (bukan dihapus) saat reset
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
-- Email unik tanpa membedakan huruf besar/kecil (FR-A2)
CREATE UNIQUE INDEX users_email_uq ON users (lower(email));

-- Tepat satu baris. Daftar bug aktif TIDAK disimpan di sini (berasal dari env BUGS).
CREATE TABLE qa_settings (
  id                   smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  latency_ms           int NOT NULL DEFAULT 0 CHECK (latency_ms BETWEEN 0 AND 10000),
  error_rate           numeric(4,3) NOT NULL DEFAULT 0 CHECK (error_rate BETWEEN 0 AND 1),
  price_drift_pct      numeric(5,2) NOT NULL DEFAULT 0 CHECK (price_drift_pct BETWEEN -50 AND 100),
  time_offset_minutes  int NOT NULL DEFAULT 0 CHECK (time_offset_minutes >= 0),  -- hanya maju
  session_epoch        int NOT NULL DEFAULT 1,        -- naik setiap reset, ikut tertanam di JWT dan cookie akses
  seed_base_date       date,                          -- tanggal acuan seed dan harga statis; null sampai seed pertama
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO qa_settings (id) VALUES (1);
```

`seed_base_date` diisi oleh skrip seed dari `SEED_BASE_DATE` (wajib, `YYYY-MM-DD`). Selama masih `NULL`, aplikasi menolak menghitung harga dan menampilkan pesan "database belum di-seed". Tanggal acuan harga statis dan jendela jadwal dibaca dari kolom ini, bukan dari env, sehingga tetap benar setelah aplikasi dihidupkan ulang pada hari lain.

### 4.2 Data referensi (hasil seed)

```sql
CREATE TABLE airports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  iata        char(3) NOT NULL UNIQUE,
  name        text NOT NULL,
  city        text NOT NULL,
  country     char(2) NOT NULL,
  tz          text NOT NULL,                          -- zona IANA, mis. 'Asia/Jakarta'
  is_hub      boolean NOT NULL DEFAULT false,         -- hub: titik transit dan ujung rute di routes.json
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Autocomplete (FR-S1): kode (UNIQUE di atas), kota, nama
CREATE INDEX airports_city_idx ON airports (lower(city) text_pattern_ops);
CREATE INDEX airports_name_idx ON airports (lower(name) text_pattern_ops);

CREATE TABLE airlines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  iata        char(2) NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Satu baris per penerbangan per kabin. id baris ini yang dipilih pembeli dan dikirim ke quote dan pesanan.
CREATE TABLE flights (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  airline_id      uuid NOT NULL REFERENCES airlines(id),
  flight_no       text NOT NULL,                      -- mis. 'GA826'
  origin_id       uuid NOT NULL REFERENCES airports(id),
  destination_id  uuid NOT NULL REFERENCES airports(id),
  depart_at       timestamptz NOT NULL,
  arrive_at       timestamptz NOT NULL,
  cabin           cabin_class NOT NULL,
  base_price      bigint NOT NULL CHECK (base_price > 0),   -- sen USD per dewasa, sebelum faktor
  baggage_kg      int NOT NULL DEFAULT 0 CHECK (baggage_kg >= 0),
  seats_total     int NOT NULL CHECK (seats_total > 0),
  seats_left      int NOT NULL CHECK (seats_left >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (origin_id <> destination_id),
  CHECK (arrive_at > depart_at),
  CHECK (seats_left <= seats_total),
  UNIQUE (airline_id, flight_no, depart_at, cabin)
);
-- Penerbangan langsung dan segmen terakhir transit: rute + kabin + waktu
CREATE INDEX flights_search_idx      ON flights (origin_id, destination_id, cabin, depart_at);
-- Segmen pertama dan tengah transit: asal + kabin + jendela waktu (tujuan belum diketahui)
CREATE INDEX flights_origin_time_idx ON flights (origin_id, cabin, depart_at);

-- Kurs tetap. rate = berapa satuan mata uang per 1 USD (satuan utama, bukan satuan terkecil).
CREATE TABLE fx_rates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  base        char(3) NOT NULL DEFAULT 'USD' CHECK (base = 'USD'),
  quote       char(3) NOT NULL UNIQUE,
  rate        numeric(18,8) NOT NULL CHECK (rate > 0),
  minor_units smallint NOT NULL CHECK (minor_units IN (0, 2)),  -- IDR, JPY = 0; lainnya 2
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
```

### 4.3 Pesanan

```sql
CREATE TABLE bookings (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid REFERENCES users(id),    -- null untuk guest
  guest_id               uuid,                         -- dari cookie guest_id (tidak bertanda tangan), untuk hitung batas PENDING
  pnr                    char(6) NOT NULL UNIQUE,      -- huruf besar + angka, tanpa 0/O/1/I
  status                 booking_status NOT NULL DEFAULT 'PENDING',
  trip_type              text NOT NULL CHECK (trip_type IN ('one_way', 'round_trip')),
  adult_count            int NOT NULL CHECK (adult_count >= 0),
  child_count            int NOT NULL DEFAULT 0 CHECK (child_count >= 0),
  infant_count           int NOT NULL DEFAULT 0 CHECK (infant_count >= 0),
  is_international       boolean NOT NULL,             -- menentukan wajib paspor
  currency               char(3) NOT NULL,
  fx_rate                numeric(18,8) NOT NULL CHECK (fx_rate > 0),   -- kurs terkunci saat dibuat
  price_breakdown        jsonb NOT NULL,               -- sen USD, lihat di bawah
  total_amount           bigint NOT NULL CHECK (total_amount > 0),     -- total_usd x fx_rate, dibulatkan sekali, dalam currency
  contact_email          text,                         -- diisi lewat PUT passengers; wajib sebelum bayar
  contact_phone          text,
  hold_expires_at        timestamptz NOT NULL,
  refund_reason          text,                         -- alasan pembeli
  refund_requested_at    timestamptz,
  refund_decision_reason text,                         -- cadangan, lihat catatan di bawah
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR guest_id IS NOT NULL),
  CHECK (price_breakdown ?& ARRAY['fare_subtotal', 'tax', 'service_fee', 'platform_fee', 'total_usd'])
);
CREATE INDEX bookings_user_idx    ON bookings (user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX bookings_guest_idx   ON bookings (guest_id) WHERE guest_id IS NOT NULL;
CREATE INDEX bookings_email_idx   ON bookings (lower(contact_email));
CREATE INDEX bookings_status_idx  ON bookings (status, created_at DESC);
-- Sapu hold kedaluwarsa dan hitung PENDING
CREATE INDEX bookings_pending_idx ON bookings (hold_expires_at) WHERE status = 'PENDING';

-- Satu baris per segmen. Pesanan memuat 1 sampai 6 segmen.
CREATE TABLE booking_segments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id       uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  flight_id        uuid NOT NULL REFERENCES flights(id),
  trip             trip_direction NOT NULL,            -- 'outbound' atau 'return'
  position         int NOT NULL CHECK (position BETWEEN 1 AND 6),   -- urutan di seluruh pesanan
  seats            int NOT NULL CHECK (seats > 0),     -- kursi tertahan = dewasa + anak (bayi tidak memakai kursi)
  fare_usd_cents   bigint NOT NULL CHECK (fare_usd_cents >= 0),     -- subtotal tarif segmen ini
  flight_snapshot  jsonb NOT NULL,                     -- data penerbangan saat dipesan
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, position),
  UNIQUE (booking_id, flight_id)
);
CREATE INDEX booking_segments_flight_idx ON booking_segments (flight_id);

CREATE TABLE passengers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id        uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  position          int NOT NULL CHECK (position BETWEEN 1 AND 9),
  type              passenger_type NOT NULL,
  first_name        text NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 50),
  last_name         text NOT NULL CHECK (char_length(last_name) BETWEEN 1 AND 50),
  dob               date NOT NULL,
  nationality       char(2) NOT NULL,
  passport_number   text CHECK (passport_number ~ '^[A-Za-z0-9]{6,9}$'),
  passport_expires  date,
  passport_country  char(2),
  passport_last4    text GENERATED ALWAYS AS (right(passport_number, 4)) STORED,  -- untuk tampilan dimasking
  ticket_number     text UNIQUE,                       -- diisi saat bayar: '999' || lpad(nextval('ticket_number_seq')::text, 10, '0')
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (booking_id, position)
);
```

`price_breakdown` (sen USD, bilangan bulat): `{"fare_subtotal": 223872, "tax": 22387, "service_fee": 1200, "platform_fee": 6186, "total_usd": 253645}`. Nilai ini `T0` (total sebelum biaya metode pembayaran). `total_amount` adalah `total_usd` x `fx_rate` dalam `currency`, dibulatkan sekali. Baris tampilan dan baris "Pembulatan" dihitung ulang dari `price_breakdown` saat objek `Booking` dibentuk.

Catatan tentang `bookings`:

- `contact_email` dan `contact_phone` boleh kosong saat pesanan dibuat. Pesanan dibuat saat itinerary dipilih, sedangkan kontak diisi bersama data penumpang lewat `PUT /bookings/{id}/passengers`. Keduanya wajib terisi sebelum pembayaran.
- Tidak ada kolom `version` dan tidak ada `access_token_hash`. Akses guest memakai cookie bertanda tangan `booking_access`, dan konkurensi memakai kunci baris.
- Komposisi penumpang (`adult_count`, `child_count`, `infant_count`) hanya dijaga di aplikasi. Database sengaja tidak memiliki `CHECK` untuk minimal 1 dewasa, bayi tidak lebih dari dewasa, atau total tidak lebih dari 9, agar pelanggaran aturan itu tidak berubah menjadi kesalahan 500 yang menutupi perilaku yang diuji.
- `refund_decision_reason` ada sesuai PRD 14.3, tetapi PRD FR-R6 mengosongkan semua kolom refund saat refund ditolak. Alasan penolakan tersimpan di `booking_status_history.reason` dan `audit_logs.diff`. Lihat bagian 10.
- `UNIQUE (booking_id, flight_id)` pada segmen mencegah penerbangan yang sama muncul dua kali dalam satu pesanan. Aturan "bandara tidak berulang" menjamin hal ini, dan batasan ini hanya pagar kedua.

### 4.4 Pembayaran, riwayat, audit

```sql
-- Satu pesanan sah punya satu baris payments. Tidak ada UNIQUE(booking_id), lihat bagian 6.
CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id        uuid NOT NULL REFERENCES bookings(id),
  status            payment_status NOT NULL DEFAULT 'paid',
  method            payment_method NOT NULL,
  amount            bigint NOT NULL CHECK (amount > 0),              -- total bayar = total_amount + surcharge_amount, dalam currency
  surcharge_amount  bigint NOT NULL DEFAULT 0 CHECK (surcharge_amount >= 0),  -- biaya metode pembayaran
  currency          char(3) NOT NULL,
  fx_rate           numeric(18,8) NOT NULL,
  paid_at           timestamptz NOT NULL,
  refund_percent    int CHECK (refund_percent IN (50, 100)),         -- diisi saat refund diajukan
  refund_amount     bigint CHECK (refund_amount >= 0),               -- diisi saat refund diajukan (tanpa biaya metode)
  refunded_at       timestamptz,                                     -- diisi saat refund disetujui
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (amount >= surcharge_amount),
  CHECK ((refund_percent IS NULL) = (refund_amount IS NULL)),
  CHECK (status <> 'refunded' OR refunded_at IS NOT NULL)
);
CREATE INDEX payments_booking_idx ON payments (booking_id);

-- Hanya ditambah, tidak diubah
CREATE TABLE booking_status_history (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id   uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  from_status  booking_status,
  to_status    booking_status NOT NULL,
  actor_type   actor_type NOT NULL,                   -- selalu diisi
  actor_id     uuid,                                  -- user id bila ada
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_status_history_idx ON booking_status_history (booking_id, created_at);

-- Aksi admin. Hanya ditambah.
CREATE TABLE audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    uuid REFERENCES users(id),
  action      text NOT NULL,                          -- mis. 'refund.approve', 'refund.reject', 'qa.reset', 'qa.seed'
  entity      text NOT NULL,                          -- mis. 'booking'
  entity_id   uuid,
  diff        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity, entity_id, created_at DESC);
```

`payments.amount` dan `surcharge_amount` mengikuti PRD bagian 8 nomor 8: total bayar USD = `T0` + biaya metode, dikonversi dengan kurs terkunci dan dibulatkan sekali. `surcharge_amount` = `amount` - `bookings.total_amount`.

### 4.5 Trigger `updated_at`

```sql
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb
      ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at'
      AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t || '_set_updated_at', t);
  END LOOP;
END $$;
```

## 5. Kueri kunci

Semua kueri dijalankan di dalam transaksi aplikasi. `$n` adalah parameter. `$now` adalah `clock.now()` dari aplikasi.

### 5.1 Aturan penguncian (mencegah deadlock)

Urutan pengambilan kunci selalu sama pada semua jalur:

1. Kunci advisory per pemilik (hanya saat membuat pesanan): `SELECT pg_advisory_xact_lock(hashtextextended('owner:' || $owner_id::text, 0));`, dengan `$owner_id` berisi user id atau `guest_id`.
2. Kunci baris pesanan: `SELECT * FROM bookings WHERE id = $1 FOR UPDATE` (bayar, batal, refund, keputusan refund).
3. Kunci baris penerbangan **berurutan menurut `id` naik**, baik untuk mengurangi maupun mengembalikan kursi.

Jalur yang mengembalikan kursi (sapu hold, batal, refund disetujui) selalu: ubah status dengan `UPDATE ... WHERE status = <status lama> RETURNING id`, lalu kunci baris penerbangan berurutan, lalu `UPDATE` kursi. Pengembalian kursi hanya terjadi di transaksi yang berhasil memindahkan status (baris yang dikembalikan `RETURNING`), sehingga kursi kembali tepat sekali per segmen (FR-X5, FR-X7). Pembuatan pesanan mengurangi kursi dalam urutan `id` yang sama, sehingga pesanan multi-segmen dengan urutan berlawanan tidak membentuk deadlock (FR-X8).

Pola bersama untuk mengembalikan kursi (`$booking_ids` = pesanan yang baru saja berpindah status):

```sql
-- 1. kunci penerbangan berurutan
SELECT id FROM flights
WHERE id IN (SELECT flight_id FROM booking_segments WHERE booking_id = ANY($booking_ids))
ORDER BY id
FOR UPDATE;

-- 2. kembalikan kursi (sekali, di transaksi yang sama dengan perpindahan status)
UPDATE flights f
SET seats_left = f.seats_left + r.seats
FROM (
  SELECT flight_id, sum(seats) AS seats
  FROM booking_segments
  WHERE booking_id = ANY($booking_ids)
  GROUP BY flight_id
) r
WHERE f.id = r.flight_id;
```

### 5.2 Sapu hold kedaluwarsa (malas, idempoten)

Dijalankan di awal pencarian, di awal pembuatan pesanan, dan saat pesanan diakses (PRD 14.6). Tidak ada worker. **`hold_expires_at <= $now` berarti kedaluwarsa.**

```sql
-- 1. pindahkan status (menunggu baris yang sedang dikunci transaksi bayar atau batal; setelah kunci
--    dilepas kondisi dievaluasi ulang, jadi pesanan yang sudah TICKETED atau CANCELLED tidak ikut)
UPDATE bookings
SET status = 'EXPIRED'
WHERE status = 'PENDING' AND hold_expires_at <= $now
RETURNING id;

-- 2. untuk setiap id yang dikembalikan: riwayat status
INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, reason)
SELECT id, 'PENDING', 'EXPIRED', 'system', 'hold_expired' FROM unnest($expired_ids::uuid[]) AS id;

-- 3. kembalikan kursi dengan pola 5.1 untuk $expired_ids
```

Untuk satu pesanan saja (saat diakses), tambahkan `AND id = $1`. Menjalankan dua kali berturut-turut aman: baris yang sudah `EXPIRED` tidak cocok lagi dengan `status = 'PENDING'`, jadi kursi tidak kembali dua kali.

### 5.3 Pembuatan pesanan: hitung `PENDING` dan hold kursi atomik

Satu transaksi. Harga sudah dihitung dan divalidasi di aplikasi.

```sql
BEGIN;
-- 1. kunci per pemilik, agar empat pembuatan serentak tidak melewati batas (FR-X6)
SELECT pg_advisory_xact_lock(hashtextextended('owner:' || $owner_id::text, 0));

-- 2. sapu hold (5.2), lalu hitung PENDING pemilik
SELECT count(*) FROM bookings WHERE status = 'PENDING' AND user_id = $1;                       -- akun
SELECT count(*) FROM bookings WHERE status = 'PENDING' AND user_id IS NULL AND guest_id = $1;  -- guest
-- hasil >= 3 -> ROLLBACK, TOO_MANY_PENDING

-- 3. untuk setiap segmen, URUT menurut flight_id naik:
UPDATE flights
SET seats_left = seats_left - $seats      -- $seats = dewasa + anak
WHERE id = $flight_id AND seats_left >= $seats
RETURNING id;
-- 0 baris -> ROLLBACK seluruh transaksi: SOLD_OUT. Kursi segmen sebelumnya ikut kembali (FR-B11).

-- 4. buat pesanan, segmen, dan riwayat
INSERT INTO bookings (...) VALUES (...);
INSERT INTO booking_segments (booking_id, flight_id, trip, position, seats, fare_usd_cents, flight_snapshot) VALUES (...);
INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id)
VALUES ($booking_id, NULL, 'PENDING', $actor, $actor_id);
COMMIT;
```

Syarat `seats_left >= $seats` pada `UPDATE` membuat pengurangan atomik: dua transaksi untuk kursi terakhir berurutan di kunci baris, yang kedua melihat `seats_left` sudah berkurang dan mendapat 0 baris (FR-X1).

### 5.4 Bayar (satu transaksi)

```sql
BEGIN;
SELECT * FROM bookings WHERE id = $1 FOR UPDATE;        -- kunci baris pesanan
-- Aplikasi memeriksa, berurutan:
--   status = 'TICKETED'                        -> selesai, kembalikan payments yang ada (FR-P5, tanpa insert)
--   status = 'EXPIRED' atau hold_expires_at <= $now -> HOLD_EXPIRED (pesanan diubah ke EXPIRED, kursi kembali)
--   status <> 'PENDING'                        -> INVALID_STATE
--   kontak/penumpang belum lengkap             -> PASSENGERS_INCOMPLETE
-- Aplikasi menghitung surcharge dari price_breakdown.total_usd dan metode, lalu amount = round((total_usd + surcharge_usd) x fx_rate)

INSERT INTO payments (booking_id, status, method, amount, surcharge_amount, currency, fx_rate, paid_at)
VALUES ($1, 'paid', $method, $amount, $amount - $total_amount, $currency, $fx, $now);

-- per penumpang
UPDATE passengers
SET ticket_number = '999' || lpad(nextval('ticket_number_seq')::text, 10, '0')
WHERE booking_id = $1;

UPDATE bookings SET status = 'TICKETED' WHERE id = $1 AND status = 'PENDING';
INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id)
VALUES ($1, 'PENDING', 'TICKETED', $actor, $actor_id);
COMMIT;
```

Dua `POST /pay` serentak: transaksi kedua menunggu di `FOR UPDATE`, lalu melihat `TICKETED` dan mengembalikan pembayaran yang sama (FR-X2). Bayar serentak dengan batal: yang memegang kunci lebih dulu menang, lawannya melihat status baru dan mendapat `INVALID_STATE` (FR-X3). Bayar serentak dengan sapu hold: sapu menunggu kunci, lalu kondisi `status = 'PENDING'` gagal jika bayar sudah selesai (FR-X4).

### 5.5 Batal

```sql
BEGIN;
SELECT * FROM bookings WHERE id = $1 FOR UPDATE;
-- status <> 'PENDING' -> INVALID_STATE; hold habis -> HOLD_EXPIRED (diubah ke EXPIRED lewat 5.2)
UPDATE bookings SET status = 'CANCELLED' WHERE id = $1 AND status = 'PENDING' RETURNING id;
INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id)
VALUES ($1, 'PENDING', 'CANCELLED', $actor, $actor_id);
-- kembalikan kursi dengan pola 5.1 untuk pesanan ini
COMMIT;
```

### 5.6 Refund

```sql
-- Pengajuan (pemilik)
BEGIN;
SELECT * FROM bookings WHERE id = $1 FOR UPDATE;       -- status harus 'TICKETED'

SELECT min(f.depart_at) AS first_departure
FROM booking_segments s JOIN flights f ON f.id = s.flight_id
WHERE s.booking_id = $1;
-- first_departure - $now > 24 jam           -> persen 100
-- 0 < selisih <= 24 jam                      -> persen 50
-- first_departure <= $now                    -> REFUND_NOT_ALLOWED

-- Nominal dari total pesanan (tanpa biaya metode), bagi bulat setengah ke atas
UPDATE payments
SET refund_percent = $pct,
    refund_amount  = ($total_amount * $pct + 50) / 100
WHERE booking_id = $1 AND status = 'paid';

UPDATE bookings
SET status = 'REFUND_REQUESTED', refund_reason = $reason, refund_requested_at = $now
WHERE id = $1 AND status = 'TICKETED';
INSERT INTO booking_status_history (...) VALUES (...);
COMMIT;
```

`$total_amount` adalah `bookings.total_amount` (termasuk biaya platform, tanpa biaya metode). Biaya metode (`payments.surcharge_amount`) tidak dikembalikan (FR-R3). Kelayakan dihitung **saat pengajuan** dan tidak dihitung ulang saat keputusan.

```sql
-- Setuju (admin)
BEGIN;
SELECT * FROM bookings WHERE id = $1 FOR UPDATE;
UPDATE bookings SET status = 'REFUNDED' WHERE id = $1 AND status = 'REFUND_REQUESTED' RETURNING id;
-- 0 baris -> INVALID_STATE (keputusan lain sudah berlaku lebih dulu, FR-X5)
UPDATE payments SET status = 'refunded', refunded_at = $now WHERE booking_id = $1 AND status = 'paid';
-- kembalikan kursi dengan pola 5.1 (tepat sekali, hanya karena UPDATE status tadi berhasil)
INSERT INTO booking_status_history (...) VALUES (...);
INSERT INTO audit_logs (actor_id, action, entity, entity_id, diff) VALUES ($admin, 'refund.approve', 'booking', $1, $diff);
COMMIT;

-- Tolak (admin): kembali TICKETED, semua kolom refund dikosongkan
BEGIN;
SELECT * FROM bookings WHERE id = $1 FOR UPDATE;
UPDATE bookings
SET status = 'TICKETED', refund_reason = NULL, refund_requested_at = NULL, refund_decision_reason = NULL
WHERE id = $1 AND status = 'REFUND_REQUESTED' RETURNING id;
UPDATE payments SET refund_percent = NULL, refund_amount = NULL WHERE booking_id = $1 AND status = 'paid';
INSERT INTO booking_status_history (booking_id, from_status, to_status, actor_type, actor_id, reason)
VALUES ($1, 'REFUND_REQUESTED', 'TICKETED', 'admin', $admin, $decision_reason);
INSERT INTO audit_logs (actor_id, action, entity, entity_id, diff) VALUES ($admin, 'refund.reject', 'booking', $1, $diff);
COMMIT;
```

Rumus `(total x pct + 50) / 100` adalah pembulatan setengah ke atas pada bilangan bulat.

### 5.7 Pencarian penerbangan langsung dan transit

Tanggal pencarian ditafsirkan pada zona waktu bandara asal. Ekspresi zona waktu tidak dapat memakai indeks, jadi kueri lebih dulu menyempitkan `depart_at` dalam rentang dua hari (menutup semua zona waktu), lalu memfilter tanggal lokal. Hasilnya adalah deret id penerbangan per itinerary. Harga, filter, sortir, dan batas 100 hasil diterapkan di aplikasi (harga dihitung di aplikasi, bukan di SQL).

Parameter: `$1` asal (IATA), `$2` tujuan (IATA), `$3` kabin, `$4` tanggal lokal asal, `$5` kursi dibutuhkan (dewasa + anak), `$6` `$now`, `$7` batas awal keberangkatan pertama (untuk arah pulang: `arrive_at` segmen terakhir itinerary pergi + 2 jam, selain itu `-infinity`).

```sql
WITH o AS (SELECT id, tz FROM airports WHERE iata = $1),
     d AS (SELECT id FROM airports WHERE iata = $2),
f1 AS (   -- segmen pertama: berangkat pada tanggal lokal asal
  SELECT f.*
  FROM flights f, o
  WHERE f.origin_id = o.id AND f.cabin = $3
    AND f.depart_at >= ($4::date - 1)::timestamptz
    AND f.depart_at <  ($4::date + 2)::timestamptz
    AND (f.depart_at AT TIME ZONE o.tz)::date = $4::date
    AND f.seats_left >= $5
    AND f.depart_at > $6
    AND f.depart_at >= $7
)
-- 0 transit
SELECT ARRAY[f1.id] AS flight_ids, 0 AS stops
FROM f1, d WHERE f1.destination_id = d.id

UNION ALL
-- 1 transit: asal -> hub -> tujuan
SELECT ARRAY[f1.id, f2.id], 1
FROM f1
JOIN airports h ON h.id = f1.destination_id AND h.is_hub
JOIN d ON true
JOIN flights f2
  ON f2.origin_id = h.id AND f2.destination_id = d.id AND f2.cabin = $3
 AND f2.seats_left >= $5
 AND f2.depart_at >= f1.arrive_at + interval '60 minutes'
 AND f2.depart_at <= f1.arrive_at + interval '480 minutes'
WHERE h.id <> d.id
  AND f2.arrive_at - f1.depart_at <= interval '36 hours'

UNION ALL
-- 2 transit: asal -> hub1 -> hub2 -> tujuan
SELECT ARRAY[f1.id, f2.id, f3.id], 2
FROM f1
JOIN airports h1 ON h1.id = f1.destination_id AND h1.is_hub
JOIN d ON true
JOIN flights f2
  ON f2.origin_id = h1.id AND f2.cabin = $3 AND f2.seats_left >= $5
 AND f2.depart_at >= f1.arrive_at + interval '60 minutes'
 AND f2.depart_at <= f1.arrive_at + interval '480 minutes'
JOIN airports h2 ON h2.id = f2.destination_id AND h2.is_hub
JOIN flights f3
  ON f3.origin_id = h2.id AND f3.destination_id = d.id AND f3.cabin = $3
 AND f3.seats_left >= $5
 AND f3.depart_at >= f2.arrive_at + interval '60 minutes'
 AND f3.depart_at <= f2.arrive_at + interval '480 minutes'
WHERE h1.id <> d.id                         -- tujuan tidak muncul sebagai transit
  AND h2.id <> f1.origin_id                 -- asal tidak muncul lagi sebagai transit
  AND h1.id <> h2.id                        -- hub tidak berulang
  AND f3.arrive_at - f1.depart_at <= interval '36 hours';
```

Aturan yang dijaga kueri: persinggahan hanya di hub dan di bandara yang sama (sambungan lewat `origin_id` = `destination_id` sebelumnya), lama transit 60 sampai 480 menit, kabin sama (`cabin = $3` pada setiap segmen), bandara tidak berulang, durasi total maksimal 36 jam, dan kursi cukup pada setiap segmen (FR-S9, FR-S12). Karena semua rute di seed adalah antar hub, asal dan tujuan itinerary yang punya hasil juga hub. Bandara non-hub tidak punya rute, sehingga mencari dari atau ke bandara itu menghasilkan keadaan kosong (FR-S10).

Untuk `leg = return`, `$7` adalah `arrive_at` segmen terakhir itinerary pergi ditambah dua jam (diambil dari database berdasarkan `outbound_itinerary`), dibandingkan dalam UTC (FR-S5).

Validasi rantai untuk `quote` dan pembuatan pesanan memakai logika yang sama atas deret id yang dikirim klien, dengan membaca baris `flights` dan memeriksa tiap sambungan di aplikasi.

### 5.8 Akses pesanan

```sql
-- Pemilik akun
SELECT * FROM bookings WHERE id = $1 AND user_id = $2;

-- Guest: id harus ada di cookie booking_access (diperiksa di aplikasi), lalu
SELECT * FROM bookings WHERE id = $1;
-- Bukan pemilik atau tidak ada: aplikasi menjawab 404 (FR-A8)

-- Lookup PNR + email (email tanpa membedakan huruf besar/kecil)
SELECT * FROM bookings WHERE pnr = upper($1) AND lower(contact_email) = lower($2);
```

### 5.9 Invarian kursi (alat bantu pemeriksaan)

Setiap pesanan yang memegang kursi (`PENDING`, `TICKETED`, `REFUND_REQUESTED`) harus sesuai dengan `seats_total - seats_left`. Kueri ini seharusnya tidak mengembalikan baris:

```sql
SELECT f.id, f.seats_total - f.seats_left AS held_in_flight,
       coalesce(sum(s.seats) FILTER (WHERE b.status IN ('PENDING', 'TICKETED', 'REFUND_REQUESTED')), 0) AS held_in_bookings
FROM flights f
LEFT JOIN booking_segments s ON s.flight_id = f.id
LEFT JOIN bookings b ON b.id = s.booking_id
GROUP BY f.id
HAVING f.seats_total - f.seats_left
    <> coalesce(sum(s.seats) FILTER (WHERE b.status IN ('PENDING', 'TICKETED', 'REFUND_REQUESTED')), 0);
```

## 6. Integritas dan aturan data

- **Kursi:** `seats_left` tidak boleh negatif dan tidak boleh melebihi `seats_total` (CHECK). Penambahan kursi hanya lewat sapu hold, batal, atau refund disetujui, masing-masing tepat sekali per segmen (5.1).
- **Satu pesanan, satu pembayaran sah.** Tidak ada `UNIQUE (booking_id)` pada `payments`. Keputusan ini sengaja agar bug latihan `double_pay` (PRD bagian 11) dapat membuat dua baris `payments` untuk satu pesanan. Jaminan "tepat satu pembayaran" dipegang aplikasi lewat `SELECT ... FOR UPDATE` pada baris pesanan dan pemeriksaan status (5.4).
- **Perubahan status selalu menulis riwayat** di `booking_status_history` dalam transaksi yang sama, dengan `actor_type` terisi.
- **Komposisi penumpang:** jumlah dan tipe baris `passengers` harus sama dengan `adult_count`, `child_count`, `infant_count`. Diperiksa di aplikasi saat `PUT /bookings/{id}/passengers`. Tidak ada constraint database.
- **Hapus akun:** tidak ada fitur hapus akun di MVP. Reset menghapus pengguna non-seed bersama pesanannya. Kunci asing `bookings.user_id` tidak memakai cascade, jadi reset mengosongkan pesanan lebih dulu.
- **Kunci asing penerbangan:** `booking_segments.flight_id` tanpa cascade. Seed ulang penerbangan mensyaratkan data transaksi sudah kosong (bagian 8).
- **Sequence nomor tiket** tidak diatur ulang oleh reset. Nomor tiket tetap unik lintas reset.

### Catatan fasilitator: bug race dan constraint database

Constraint di atas sengaja membiarkan bug race tetap teramati, bukan berubah menjadi kesalahan 500:

- **`race_oversell`** menggantikan `UPDATE ... WHERE seats_left >= $seats` dengan baca-lalu-tulis (`SELECT seats_left` lalu `UPDATE ... SET seats_left = $nilai_terbaca - $seats` tanpa syarat). Dua transaksi serentak untuk kursi terakhir sama-sama membaca 1 dan sama-sama menulis 0. Nilai 0 memenuhi `CHECK (seats_left >= 0)` dan `seats_left <= seats_total`, jadi kedua pesanan berhasil dan satu kursi terjual dua kali. Gejalanya terlihat di invarian 5.9: `held_in_bookings` lebih besar dari `held_in_flight`.
- **`race_seat_double_release`**: batal dan sapu hold serentak mengembalikan kursi dua kali. `seats_left` melebihi nilai yang benar. Jika penerbangan itu tidak punya pesanan lain, nilainya bisa melewati `seats_total` dan `CHECK (seats_left <= seats_total)` menggagalkan transaksi (kesalahan 500). Untuk penerbangan dengan pesanan lain, kelebihan itu teramati lewat invarian 5.9.
- **`race_pending_limit`**: hitung `PENDING` tanpa kunci advisory (langkah 1 di 5.3). Empat pembuatan serentak sama-sama menghitung kurang dari 3 dan semuanya lolos. Tidak ada constraint database yang menghalangi, sehingga gejalanya terlihat langsung di `SELECT count(*) ... WHERE status = 'PENDING'`.
- **`double_pay`**: tanpa kunci baris di 5.4, dua baris `payments` terbentuk karena tidak ada `UNIQUE (booking_id)`.

## 7. Seed

Dibuat oleh skrip `db/seed` dengan generator ber-seed tetap (`SEED=42`) dan tanggal acuan `SEED_BASE_DATE` (wajib, `YYYY-MM-DD`, disalin ke `qa_settings.seed_base_date`). Seed yang sama dengan tanggal acuan yang sama menghasilkan data yang sama persis. Seluruh waktu penerbangan relatif terhadap `SEED_BASE_DATE`. **Angka di bagian ini mengikuti PRD bagian 10, dan jika berbeda, angka PRD berlaku.**

### 7.1 Ringkasan data

| Data | Jumlah / isi |
|---|---|
| Bandara | ~300 dari `db/seed/airports.json` (kode, nama, kota, negara, zona waktu) |
| Hub | ~28 bandara bertanda `is_hub = true` |
| Maskapai | ~40 dari `db/seed/airlines.json` |
| Rute | ~150 pasangan dari `db/seed/routes.json`, semuanya antar hub, masing-masing berlaku dua arah |
| Penerbangan | 1 sampai 3 per hari per arah per rute, jendela 30 hari (`SEED_BASE_DATE` sampai `SEED_BASE_DATE + 29`) |
| Baris `flights` | ~54.000 (150 rute x 2 arah x rata-rata 2 penerbangan x 30 hari x 3 kabin) |
| Kurs | 8 mata uang, tetap |
| Akun | 2 akun uji |

Bandara non-hub (~270) tetap ada di autocomplete, tetapi tidak punya rute. Mencari rute dari atau ke bandara itu menghasilkan keadaan kosong (FR-S10). Ini disengaja untuk latihan. Pasangan hub yang tidak punya rute langsung tetap dapat dijangkau lewat 1 atau 2 transit di hub lain (FR-S12).

### 7.2 Hub

Sekitar 28 hub: CGK, DPS, SUB, KNO, UPG (domestik Indonesia), SIN, KUL, BKK, HKG, NRT, ICN, PEK, PVG, TPE, MNL, SYD, MEL, DEL, BOM, DXB, DOH, IST, LHR, CDG, FRA, AMS, JFK, LAX.

### 7.3 Rute (`db/seed/routes.json`)

Daftar tetap, bukan acak, agar penguji dapat dipandu ke rute yang ada. Format:

```json
[
  { "a": "CGK", "b": "SIN" },
  { "a": "CGK", "b": "DPS" },
  { "a": "SIN", "b": "LHR" }
]
```

Komposisi sekitar 150 pasangan:

| Kelompok | Jumlah | Contoh |
|---|---|---|
| Domestik Indonesia (semua pasangan lima hub) | 10 | CGK-DPS, CGK-SUB, DPS-UPG |
| Indonesia ke Asia, Oseania, Timur Tengah | ~60 | CGK-SIN, DPS-SYD, CGK-NRT |
| Antar-Asia dan Timur Tengah | ~50 | SIN-HKG, NRT-ICN, DXB-DEL |
| Jarak jauh (Eropa, Amerika) | ~30 | DXB-LHR, SIN-LHR, NRT-LAX |

Setiap pasangan menghasilkan penerbangan untuk dua arah. Contoh transit dalam [API.md](API.md): CGK-SIN dan SIN-LHR ada sebagai rute langsung, sedangkan CGK-LHR tidak, sehingga CGK ke LHR dijangkau lewat satu transit di SIN.

### 7.4 Aturan pembangkitan penerbangan

Untuk setiap rute, setiap arah, setiap hari dalam jendela 30 hari:

1. Jumlah penerbangan = 1 + (hash deterministik dari rute, arah, dan hari) modulo 3.
2. Maskapai dipilih deterministik dari maskapai yang terkait dengan negara asal atau tujuan.
3. Jam berangkat tersebar sepanjang hari (zona waktu bandara asal), dikonversi ke UTC.
4. Durasi = jarak lingkaran besar (km) dibagi 800 km/jam, ditambah 30 menit, dibulatkan ke menit. `arrive_at = depart_at + durasi`.
5. Setiap penerbangan membuat tiga baris kabin dengan data berikut.

| Kabin | `base_price` (sen USD) | `seats_total` | `baggage_kg` |
|---|---|---|---|
| economy | 4000 + 8 x jarak_km | 150 | 20 (sebagian maskapai 0) |
| premium | 1,6 x harga economy | 30 | 30 |
| business | 2,8 x harga economy | 20 | 40 |

Contoh: CGK ke SIN (880 km): economy 4000 + 8 x 880 = 11040 sen, durasi 880 / 800 jam + 30 menit = 96 menit. SIN ke LHR (10840 km): economy 4000 + 8 x 10840 = 90720 sen, durasi 843 menit. Harga hasil perkalian (premium dan business) dibulatkan setengah ke atas ke sen.

`seats_left` awal sama dengan `seats_total`. Nomor penerbangan deterministik dari kode maskapai dan urutan.

Faktor hari-sebelum-berangkat dan faktor tipe penumpang tidak disimpan. Keduanya dihitung di aplikasi dari `qa_settings.seed_base_date` (atau jam sistem bila `DYNAMIC_PRICING=true`) per PRD bagian 8.

### 7.5 Kurs tetap

Dasar USD. `minor_units` adalah jumlah desimal satuan terkecil.

| Mata uang | `rate` | `minor_units` |
|---|---|---|
| USD | 1,00000000 | 2 |
| IDR | 16000,00000000 | 0 |
| EUR | 0,92000000 | 2 |
| JPY | 150,00000000 | 0 |
| SGD | 1,35000000 | 2 |
| MYR | 4,70000000 | 2 |
| AUD | 1,50000000 | 2 |
| GBP | 0,79000000 | 2 |

Setelah seed, nilainya tidak berubah.

### 7.6 Akun uji

| Peran | Email | Password | `is_seed` |
|---|---|---|---|
| User | `user@test.local` | `Test1234!` | true |
| Admin | `admin@test.local` | `Test1234!` | true |

Password disimpan sebagai hash argon2. Akun ini hanya untuk sandbox dan lokal.

## 8. Reset dan seed ulang

Operasi dijalankan oleh `POST /qa/reset` dan `POST /qa/seed` (hanya jika `QA_MODE=true`, peran admin).

**Reset** (cepat, target < 30 detik), dalam satu transaksi:

```sql
BEGIN;
TRUNCATE booking_status_history, payments, passengers, booking_segments, bookings, audit_logs;
DELETE FROM users WHERE NOT is_seed;
-- Akun seed dipulihkan ke kondisi awal (password, peran, bahasa, mata uang), mis. UPSERT dari definisi seed
UPDATE flights SET seats_left = seats_total;
UPDATE qa_settings
SET time_offset_minutes = 0,
    session_epoch = session_epoch + 1       -- semua sesi dan cookie akses lama menjadi tidak valid
WHERE id = 1;
COMMIT;
```

Reset **tidak** membangkitkan ulang data referensi (bandara, maskapai, penerbangan, kurs) dan **tidak** mengubah pengaturan chaos (`latency_ms`, `error_rate`, `price_drift_pct`). Perubahan `session_epoch` membuat JWT dan cookie `booking_access` lama diabaikan pada endpoint publik dan ditolak (401) pada endpoint yang butuh login, sehingga pengguna harus masuk lagi. Sequence `ticket_number_seq` tidak diatur ulang.

**Seed ulang** (`POST /qa/seed`, target < 120 detik) selalu menjalankan reset lebih dulu agar tidak ada pesanan yang menggantung, lalu menghapus dan membangkitkan ulang seluruh data referensi (`airports`, `airlines`, `flights`, `fx_rates`) dari `db/seed` dengan `SEED` dan `SEED_BASE_DATE` yang berlaku. Terakhir `qa_settings.seed_base_date` diisi dari `SEED_BASE_DATE`. Karena `booking_segments.flight_id` menunjuk ke `flights`, urutan hapus adalah `booking_segments` (lewat reset), lalu `flights`, lalu bandara dan maskapai.

`npm run dev` menjalankan migrasi, dan jika database kosong (tabel `airports` tanpa baris) juga menjalankan seed (PRD bagian 9).

## 9. Indeks dan performa

- Penerbangan langsung dan segmen terakhir transit memakai `flights_search_idx` (asal, tujuan, kabin, `depart_at`). Segmen pertama dan tengah memakai `flights_origin_time_idx` (asal, kabin, `depart_at`) karena tujuan belum diketahui. Jendela transit 60 sampai 480 menit mempersempit sambungan, dan tabel `airports.is_hub` memangkas persinggahan ke ~28 bandara.
- Target performa: pencarian (termasuk itinerary transit) p95 di bawah 1 detik pada ~54.000 baris. Periksa rencana kueri 5.7 dengan `EXPLAIN ANALYZE` untuk pasangan asal-tujuan terjauh (dua transit) sebelum rilis.
- `bookings_pending_idx` (parsial pada `status = 'PENDING'`) menjaga sapu hold dan hitung `PENDING` tetap cepat.
- Tidak perlu partisi atau replika untuk sandbox satu orang.

## 10. Hal yang belum jelas di PRD (diasumsikan di dokumen ini)

- **`refund_decision_reason`.** PRD 14.3 mencantumkan kolom ini, tetapi FR-R6 dan nomor 27 bagian 19 mengosongkan semua kolom refund saat ditolak. Dokumen ini mengosongkannya juga dan menyimpan alasan penolakan di `booking_status_history.reason` dan `audit_logs.diff`. Kolom itu tetap ada tetapi praktis tidak terisi.
- **`UNIQUE (booking_id, flight_id)`.** Tidak disebut PRD. Ditambahkan sebagai pagar kedua atas aturan "bandara tidak berulang".
- **Penyimpanan nomor paspor.** PRD menyebut paspor tidak dienkripsi dan dimasking. `passport_number` disimpan teks biasa dan `passport_last4` adalah kolom hasil (generated).
- **`total_usd_cents`.** Tidak ada kolom terpisah. Total USD ada di `price_breakdown.total_usd`.
- **Waktu tunggu kunci.** PRD tidak menyebut batas waktu tunggu kunci baris. Disarankan `lock_timeout` beberapa detik agar permintaan serentak yang macet gagal dengan 500 daripada menggantung.
