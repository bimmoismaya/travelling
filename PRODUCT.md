# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Pengguna utama: penguji QA yang berlatih menguji alur pembelian tiket pesawat (cari, pilih itinerary, isi penumpang, pilih metode bayar, bayar, e-ticket, batal, refund, akses pesanan guest). Tiap penguji menjalankan satu instance sendiri di komputernya.

Pengguna sekunder: fasilitator pelatihan dan admin. Mereka memakai panel `/admin/qa` (reset, seed, chaos, offset jam) dan `/admin/bookings` (menyetujui atau menolak refund).

## Product Purpose

Flight Ticket Sandbox adalah situs penjualan tiket pesawat tiruan untuk latihan testing tim QA. Bukan produk komersial. Berhasil bila penguji bisa menemukan bug, termasuk bug sengaja dan bug konkurensi, lewat UI yang berperilaku seperti situs tiket sungguhan.

## Positioning

Situs tiket yang sengaja menyimpan 18 bug sengaja dan menangani konkurensi dengan benar, dengan alat QA bawaan (reset data, seed deterministik, chaos, majukan jam). Situs tiket nyata tidak menyediakan itu.

## Operating Context

- Semua data penerbangan adalah mock (seed deterministik). Tidak ada tiket, uang, atau data pelanggan asli.
- Pembayaran adalah satu tombol "Bayar sekarang" setelah memilih metode. Metode selain Saldo Platform dikenai biaya tambahan.
- Penerbangan langsung dan transit sampai 2 persinggahan, one-way dan round-trip, hold pesanan 15 menit.
- Dua bahasa (ID, EN) dan delapan mata uang dengan kurs tetap. Waktu tampil di zona waktu bandara.
- Rute utama: `/`, `/flights`, `/booking/[id]`, `/booking/[id]/ticket`, `/manage`, `/login`, `/register`, `/account/bookings`, `/help`, `/admin/bookings`, `/admin/qa`.

## Capabilities and Constraints

- Satu aplikasi Next.js (App Router) + TypeScript + Tailwind, PostgreSQL, `next-intl`.
- `data-testid` stabil pada semua elemen interaktif dan hasil penting. Tes QA bergantung padanya, jadi tidak boleh diganti nama tanpa konfirmasi (AGENTS.md).
- Panel `/admin/qa` hanya dirender bila `QA_MODE=true`.
- Fitur di luar PRD tidak boleh ditambah.

## Brand Commitments

Penanda "TEST ONLY" pada e-ticket dan teks "Situs latihan, bukan tiket asli" harus tetap ada. UI dimaksudkan realistis seperti agen tiket online nyata supaya latihan relevan, tanpa meniru merek nyata.

## Evidence on Hand

- Data penerbangan seed (mock), akun uji `user@test.local` dan `admin@test.local`.
- Tidak ada merek, logo, testimoni, atau pelanggan nyata. Jangan dikarang.

## Product Principles

1. Realistis agar latihan bermakna: alur dan tampilan mengikuti kebiasaan situs tiket nyata.
2. Stabil untuk diuji: struktur dan `data-testid` tidak berubah tanpa alasan.
3. Jujur soal status sandbox: tanda "TEST ONLY" selalu jelas.
4. UI tidak boleh membocorkan bug sengaja kepada penguji.
5. Angka, waktu, dan biaya harus terbaca jelas di semua bahasa dan mata uang.
