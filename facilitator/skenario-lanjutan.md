# Skenario lanjutan (JANGAN dibagikan ke penguji)

Latihan tambahan setelah L1-L14 di `docs/latihan.md`. Aktifkan bug lewat `BUGS`, atur chaos lewat panel `/admin/qa` atau `PUT /api/v1/qa/chaos`.

1. **Campuran dua bug harga**: `BUGS=transit_fee_once,platform_fee_min_ignored`. Penguji membandingkan total dengan hitungan manual dari bagian harga di halaman bantuan untuk itinerary 3 segmen dan pesanan sangat murah.
2. **Harga dinamis**: jalankan dengan `DYNAMIC_PRICING=true` lalu majukan jam (`POST /qa/time/advance`). Penguji menjelaskan mengapa harga berubah dan bahwa pesanan lama tidak berubah (harga terkunci).
3. **Chaos latensi**: `latency_ms=3000`. Penguji menilai indikator loading, tombol Bayar nonaktif setelah klik, dan tidak ada pembayaran ganda.
4. **Chaos error acak**: `error_rate=0.3`. Penguji mencari pesan error yang tidak membantu atau aksi yang gagal setengah jalan (status tidak konsisten setelah 500).
5. **Drift harga**: `price_drift_pct=5`. Penguji memverifikasi satu kali `PRICE_CHANGED` lalu total baru diterima, dan UI menampilkan total baru.
6. **Konkurensi ganda**: `BUGS=race_oversell,double_pay`. Penguji menyusun skrip paralel (lihat bawah) untuk kursi terakhir lalu bayar ganda dan menjelaskan invarian yang dilanggar (`seats_left`, jumlah baris `payments`).
7. **Waktu**: `expired_payable` bersama majukan jam 16 menit, lalu bandingkan jalur UI dan API.
8. **Tanpa bug (regresi)**: kosongkan `BUGS`, ulangi 1, 6, 7 dan pastikan semua perilaku benar. Ini juga bahan verifikasi fasilitator.

## Cara menguji konkurensi di kelas (diputuskan: `curl` paralel, tanpa skrip atau k6)
Tidak ada skrip atau dependensi baru. Pakai `curl` paralel dari shell:

```bash
# 2 pembayaran serentak ke pesanan yang sama (cookie jar berisi booking_access)
for i in 1 2; do curl -s -b jar.txt -X POST localhost:3000/api/v1/bookings/$ID/pay \
  -H 'content-type: application/json' -d '{"method":"platform_balance"}' & done; wait
```

Untuk jumlah lebih besar: `seq 20 | xargs -P20 -I{} curl ...`. Batas wajar puluhan permintaan (SECURITY.md). Pembatas laju hanya untuk login, pencarian, lookup; `/bookings` dan `/pay` tidak dibatasi.

## Distribusi tanpa kebocoran (diputuskan: paket tanpa `facilitator/` dan tanpa komentar penanda)
- `BUGS` hanya di `.env` fasilitator; penguji menerima `.env.example` tanpa `BUGS`.
- Untuk latihan formal: bangun paket (mis. image) dari salinan repo yang menghapus folder `facilitator/` dan komentar `INTENTIONAL-BUG` (`find src -name '*.ts*' -exec sed -i '/INTENTIONAL-BUG/d' {} +`; semua komentar penanda berdiri sendiri satu baris, jadi aman, dan `tsc` tetap lulus; cabang bug sendiri tidak dihapus), karena komentar itu menunjuk baris bug. Risiko diketahui: penguji yang membaca kode instansnya sendiri dapat menemukan cabang bug.
