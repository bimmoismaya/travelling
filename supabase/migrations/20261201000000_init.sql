-- Skema lengkap untuk Supabase (satu migrasi). Isi sama dengan db/migrations/001_init.sql,
-- ditambah pengaman Supabase di bagian akhir (RLS). Jalankan lewat SQL Editor atau 'supabase db push'.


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
$$ LANGUAGE plpgsql SET search_path = '';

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

-- Supabase membuka skema public lewat PostgREST (anon/authenticated key).
-- Aplikasi memakai koneksi Postgres langsung (DATABASE_URL, role postgres, melewati RLS),
-- jadi RLS tanpa policy menutup akses API Supabase tanpa mengubah perilaku aplikasi.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
