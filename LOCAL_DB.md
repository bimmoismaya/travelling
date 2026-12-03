# LOCAL_DB.md

Panduan menjalankan database dan aplikasi di komputer sendiri. Kebutuhan produk ada di [PRD.md](PRD.md) (versi 4), skema di [DATABASE.md](DATABASE.md). Jika dokumen ini bertentangan dengan PRD, PRD yang menang.

## 1. Model: satu instance per orang
Setiap penguji menjalankan PostgreSQL dan aplikasi Next.js miliknya sendiri di komputernya. Tidak ada server bersama di MVP (PRD bagian 1 dan 4). Akibatnya:

- Reset data, pengaturan chaos, offset jam, dan bug aktif hanya memengaruhi pemilik instance.
- Penguji boleh mereset kapan saja tanpa mengganggu orang lain.
- Fasilitator menentukan bug aktif lewat variabel `BUGS` di `.env` instance masing-masing (bagian 3). Penguji sebaiknya tidak membuka isi `BUGS`. Catatan: karena `.env` dan kode ada di komputer penguji, pengamanan ini hanya mencegah bocor tidak sengaja (lihat [SECURITY.md](SECURITY.md)).

Layanan eksternal yang dibutuhkan hanya satu: **PostgreSQL 16**. Tidak ada Redis, antrean, layanan email, atau gateway pembayaran.

## 2. Prasyarat
- Docker dan Docker Compose v2 (`docker compose version`)
- Node.js 20 LTS dan npm
- Klien SQL opsional: `psql`, DBeaver, atau TablePlus
- Sistem operasi: Linux, macOS, atau Windows dengan WSL

## 3. Konfigurasi `.env`
Salin `.env.example` menjadi `.env` (berkas contoh dibuat saat kode aplikasi dibuat). Isi yang diharapkan:

```
DATABASE_URL=postgres://flight:flight_local@localhost:5432/flight_sandbox
JWT_SECRET=ganti-dengan-string-acak-minimal-32-karakter
QA_MODE=true   # diaktifkan khusus untuk latihan di instance lokal; nilai default aplikasi dan .env.example adalah false
SEED=42
SEED_BASE_DATE=2026-12-01
DYNAMIC_PRICING=false
BUGS=
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

| Variabel | Arti |
|---|---|
| `DATABASE_URL` | Alamat PostgreSQL. Kredensial di atas hanya untuk lokal |
| `JWT_SECRET` | Rahasia penanda tangan cookie sesi dan cookie `booking_access`. Buat sendiri, misalnya `openssl rand -base64 32` |
| `QA_MODE` | `true` mengaktifkan endpoint `/qa/*` dan panel `/admin/qa`. Selain itu endpoint menjawab 404. Jika `true` bersama `NODE_ENV=production`, aplikasi hanya mencetak peringatan di log |
| `SEED` | Benih generator data. Nilai sama menghasilkan data sama (default 42) |
| `SEED_BASE_DATE` | **Wajib diisi**, format `YYYY-MM-DD`. Jendela jadwal 30 hari berjalan dari tanggal ini sampai tanggal ini + 29 hari. Harga statis memakainya sebagai tanggal acuan. Nilai ini disimpan di `qa_settings.seed_base_date` saat seed. Kosong atau format salah: seed ditolak dengan pesan jelas |
| `DYNAMIC_PRICING` | `false` (default): harga memakai `SEED_BASE_DATE`. `true`: memakai jam sistem termasuk offset QA |
| `BUGS` | Daftar ID bug sengaja yang aktif, dipisah koma (contoh `double_pay,sort_price_text`). Kosong berarti tidak ada bug. Perubahan butuh restart aplikasi |
| `NEXT_PUBLIC_APP_URL` | Alamat dasar aplikasi |

`npm run dev` yang mengisi database kosong memakai **tanggal hari itu** sebagai `SEED_BASE_DATE` (nilai di `.env` diabaikan di langkah ini), dan mencetak peringatan bila jadwal seed sudah lebih dari 25 hari dari tanggal acuan. `npm run db:seed` dan `/qa/seed` tetap memakai nilai `.env`, jadi perbarui nilainya sebelum seed ulang. Untuk seed manual, pilih `SEED_BASE_DATE` yang dekat dengan hari pemakaian (mis. awal bulan ini atau hari ini) supaya tanggal pencarian yang wajar jatuh di dalam jendela. Tanggal pencarian harus hari ini atau lebih (tanggal lokal bandara asal), jadi jendela yang seluruhnya sudah lewat tidak berguna.

`.env` tidak boleh di-commit. Hanya `.env.example` (tanpa nilai rahasia) yang masuk repo.

## 4. Contoh `docker-compose.yml` (hanya PostgreSQL)
Berkas ini belum ada di repo. Contoh isinya:

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: flight
      POSTGRES_PASSWORD: flight_local
      POSTGRES_DB: flight_sandbox
    ports:
      - "127.0.0.1:5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./db/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U flight -d flight_sandbox"]
      interval: 5s
      retries: 10
volumes:
  pgdata:
```

Skrip init `db/init/01-test-db.sql` (belum ada) berisi satu baris yang membuat database untuk tes integrasi:

```sql
CREATE DATABASE flight_sandbox_test OWNER flight;
```

Catatan tentang skrip init:
- PostgreSQL hanya menjalankan berkas di `docker-entrypoint-initdb.d` saat volume masih kosong (pertama kali). Jika volume sudah ada dan `flight_sandbox_test` belum dibuat, buat manual:
  ```bash
  docker compose exec postgres psql -U flight -d flight_sandbox -c 'CREATE DATABASE flight_sandbox_test OWNER flight;'
  ```
  atau lakukan reset total (bagian 7).
- Tes integrasi memakai database `flight_sandbox_test`. Jalankan tes dengan `DATABASE_URL` yang menunjuk ke database itu (tidak ada variabel lingkungan tambahan). Database ini terpisah supaya tes tidak merusak data latihan di `flight_sandbox`.

Port di-bind ke `127.0.0.1` supaya database tidak terlihat dari jaringan.

### 4.1 Tanpa Docker (PostgreSQL terpasang di mesin)
Docker hanya menjalankan PostgreSQL. Jika PostgreSQL sudah terpasang (diuji pada versi 18; PRD menetapkan 16), buat user dan database sekali:
```bash
sudo -u postgres psql <<'SQL'
CREATE USER flight WITH PASSWORD 'GANTI_PASSWORD';
CREATE DATABASE flight_sandbox OWNER flight;
CREATE DATABASE flight_sandbox_test OWNER flight;
SQL
```
Lalu isi `DATABASE_URL=postgres://flight:GANTI_PASSWORD@127.0.0.1:5432/flight_sandbox` di `.env`. Tes (`npm test`) otomatis memakai `flight_sandbox_test` dengan mengganti nama database di `DATABASE_URL`.

## 5. Langkah pertama kali
```bash
cp .env.example .env              # isi JWT_SECRET dan pastikan SEED_BASE_DATE terisi
docker compose up -d postgres     # jalankan database
docker compose ps                 # tunggu status healthy
npm install
npm run dev                       # aplikasi di http://localhost:3000
```

`npm run dev` menjalankan migrasi (`db/migrations/*.sql`) dan, bila database masih kosong (belum ada data referensi), menjalankan seed otomatis: bandara, maskapai, jaringan rute hub, penerbangan 30 hari, kurs, dan akun uji. Seed default memakan waktu di bawah 120 detik (PRD bagian 12).

Perintah manual tetap tersedia, misalnya untuk debugging:
```bash
npm run db:migrate                # hanya migrasi skema
npm run db:seed                   # hanya seed (hapus dan bangkitkan ulang data referensi)
```

Perintah `npm run ...` baru tersedia setelah kode aplikasi dibuat. Sampai saat itu, skema dapat dimuat manual dari DDL di [DATABASE.md](DATABASE.md).

Pemeriksaan cepat:
```bash
docker compose exec postgres psql -U flight -d flight_sandbox -c '\dt'
docker compose exec postgres psql -U flight -d flight_sandbox -c 'SELECT count(*) FROM flights;'
docker compose exec postgres psql -U flight -d flight_sandbox -c 'SELECT seed_base_date FROM qa_settings;'
```
Hasil hitung penerbangan sekitar 54.000 baris dengan seed default.

## 6. Perintah harian
| Tujuan | Perintah |
|---|---|
| Mulai database | `docker compose up -d postgres` |
| Hentikan (data tetap) | `docker compose stop` |
| Log database | `docker compose logs -f postgres` |
| Masuk psql | `docker compose exec postgres psql -U flight -d flight_sandbox` |
| Jalankan migrasi baru | `npm run db:migrate` (atau cukup `npm run dev`) |
| Bangkitkan ulang data referensi | `npm run db:seed` atau `POST /api/v1/qa/seed` |
| Jalankan aplikasi | `npm run dev` |
| Terapkan perubahan `BUGS` | edit `.env`, hentikan lalu jalankan ulang `npm run dev` |

## 7. Reset vs seed ulang vs reset total
Ada tiga tingkat. Pilih yang paling ringan yang cukup.

| Operasi | Cara | Efek | Kapan dipakai |
|---|---|---|---|
| **Reset** (cepat, < 30 dtk) | `POST /api/v1/qa/reset` atau tombol di `/admin/qa` (butuh `QA_MODE=true`, admin) | Hapus data transaksi (pesanan, segmen, penumpang, pembayaran, riwayat, audit log) dan pengguna non-seed. Akun seed dikembalikan ke kondisi awal. `seats_left` kembali ke `seats_total`. Offset jam kembali 0. `session_epoch` naik, sehingga semua sesi dan cookie `booking_access` lama ditolak (perlu login lagi). **Tidak** membangkitkan ulang data referensi. **Tidak** mengubah pengaturan chaos | Awal setiap sesi latihan, atau setelah data kotor. Jangan reset saat uji serentak berjalan: `TRUNCATE` menunggu transaksi lain (maks `lock_timeout` 5 dtk, lalu gagal) |
| **Seed ulang** | `POST /api/v1/qa/seed` atau `npm run db:seed` | Menjalankan reset lebih dulu, lalu menghapus dan membangkitkan ulang data referensi (bandara, maskapai, penerbangan, kurs) dari `SEED` dan `SEED_BASE_DATE`. Menyimpan tanggal acuan di `qa_settings.seed_base_date` | Mengganti `SEED` atau `SEED_BASE_DATE`, atau jendela jadwal sudah terlalu lama |
| **Reset total** | Hapus volume lalu ulangi langkah pertama | Database kosong sama sekali | Migrasi gagal di tengah atau skema berubah |

Reset total:
```bash
docker compose down -v
docker compose up -d postgres
npm run dev                       # migrasi dan seed otomatis
```

Pengaturan chaos (`latency_ms`, `error_rate`, `price_drift_pct`) sengaja tidak dikembalikan oleh reset. Matikan lewat panel `/admin/qa` atau `PUT /api/v1/qa/chaos` bila tidak diperlukan lagi.

## 8. Snapshot kondisi data (opsional)
Untuk membekukan data awal sebuah skenario uji:
```bash
mkdir -p snapshots
docker compose exec -T postgres pg_dump -U flight flight_sandbox > snapshots/skenario-a.sql
# pulihkan (kosongkan database lebih dulu, misalnya lewat reset total)
docker compose exec -T postgres psql -U flight -d flight_sandbox < snapshots/skenario-a.sql
```
Folder `snapshots/` sebaiknya tidak di-commit. Snapshot memuat `qa_settings` (termasuk offset jam dan `session_epoch`), jadi sesi lama mungkin tidak valid setelah dipulihkan.

## 9. Akun uji (hasil seed)
| Peran | Email | Password |
|---|---|---|
| User | `user@test.local` | `Test1234!` |
| Admin | `admin@test.local` | `Test1234!` |

Hanya untuk lokal. Akun ini (`users.is_seed = true`) dibuat ulang setiap seed atau reset. Pengguna yang dibuat lewat pendaftaran dihapus oleh reset.

## 10. Masalah umum
| Gejala | Penyebab | Solusi |
|---|---|---|
| `port 5432 already in use` | PostgreSQL lain berjalan | Hentikan, atau ubah port host (`"127.0.0.1:5433:5432"`) dan `DATABASE_URL` |
| `connection refused` | Kontainer belum siap | Tunggu healthcheck, cek `docker compose ps` |
| `password authentication failed` | Volume lama dengan kredensial lain | `docker compose down -v` lalu naikkan ulang |
| `database "flight_sandbox_test" does not exist` | Skrip init tidak jalan karena volume sudah ada | Buat manual (bagian 4) atau reset total |
| Seed ditolak, pesan tentang `SEED_BASE_DATE` | Nilai kosong atau bukan `YYYY-MM-DD` | Isi `SEED_BASE_DATE` di `.env`, jalankan ulang |
| Migrasi gagal di tengah | Skema setengah jadi | Reset total (bagian 7) |
| Pencarian selalu kosong | Tanggal di luar jendela seed (`SEED_BASE_DATE` sampai +29 hari), atau asal/tujuan bukan hub | Pakai bandara hub dan tanggal dalam jendela. Pesan "Jadwal tersedia dari ... sampai ..." menunjukkan jendela yang berlaku. Atur `SEED_BASE_DATE` lalu seed ulang bila jendela sudah lewat |
| Itinerary transit tidak muncul | Tidak ada penyambung 60-480 menit di hub, atau durasi total > 36 jam | Coba tanggal lain atau pasangan hub lain. Ini perilaku normal (FR-S12) |
| Data tidak berubah setelah seed | `SEED` dan tanggal acuan sama | Ubah `SEED` atau `SEED_BASE_DATE` |
| `/qa/*` menjawab 404 | `QA_MODE` bukan `true` | Atur `QA_MODE=true`, restart |
| Perubahan `BUGS` tidak berlaku | Aplikasi belum di-restart | Restart `npm run dev` |
| Selalu diminta login ulang setelah reset | Perilaku normal (`session_epoch` naik) | Masuk lagi. Cookie lama pada halaman publik diabaikan dan dihapus otomatis |
| Respons 500 acak | Chaos `error_rate` masih aktif (reset tidak mematikannya) | Matikan di `/admin/qa` |
| Harga berubah-ubah antar hari | `DYNAMIC_PRICING=true` | Setel `false` untuk harga deterministik |

## 11. Catatan keamanan
- Bind database ke `127.0.0.1`. Jangan membuka port 5432 ke jaringan.
- Kredensial lokal bukan rahasia, tetapi jangan dipakai ulang di sistem lain.
- `QA_MODE=true` hanya untuk instance lokal ini. Aturan lengkap ada di [SECURITY.md](SECURITY.md).
- Jangan memasukkan data pribadi nyata ke aplikasi. Semua data adalah data palsu.
