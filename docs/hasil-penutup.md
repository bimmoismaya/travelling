# Hasil penutup

Dijalankan 2026-11-30 dengan `BUGS` kosong, PostgreSQL lokal, `SEED_BASE_DATE` = hari itu.

## Pengukuran (NFR)
| Hal | Batas | Hasil |
|---|---|---|
| Reset (`reset()`) | < 30 dtk | 0,1 dtk |
| Seed ulang (`seed()`, termasuk reset) | < 120 dtk | 1,6 dtk |
| Pencarian, semua pasangan hub x 4 tanggal (3.248 kueri, 3.237 memuat transit) | p95 < 1 dtk | p50 16 ms, p95 24 ms, maks 47 ms |

Catatan: diukur langsung di fungsi domain (tanpa lapisan HTTP, satu klien, tanpa chaos), pada mesin pengembang. Data seed sebesar jendela 30 hari.

## AC-1 sampai AC-24
Semua otomatis. `npm run lint` bersih, Vitest 11 berkas lulus, Playwright 6 spesifikasi lulus.

| AC | Dibuktikan oleh |
|---|---|
| 1 | `tests/search.test.ts` (bentuk item, harga mulai dari), `e2e/booking-flow.spec.ts` |
| 2 | `tests/search.test.ts` (validasi), form pencarian (validasi sisi klien) |
| 3, 4 | `tests/bookings.test.ts` (kursi berkurang, semua segmen atau tidak ada) |
| 5, 6 | `tests/bookings.test.ts`, `e2e/ticket-flow.spec.ts` |
| 7 | `tests/bookings.test.ts` (`PASSENGERS_INCOMPLETE`, `HOLD_EXPIRED`), `e2e/booking-flow.spec.ts` |
| 8, 9 | `tests/bookings.test.ts` |
| 10, 11, 12, 20 | `tests/refund.test.ts`, `tests/accounts.test.ts` |
| 13 | `tests/accounts.test.ts`, `e2e/ticket-flow.spec.ts` |
| 14 | `tests/qa.test.ts` |
| 15 | `tests/search.test.ts` (AC-15) |
| 16 | `tests/search.test.ts`, `tests/domain.test.ts`, `tests/bookings.test.ts` |
| 17, 18, 19 | `tests/pricing.test.ts`, `tests/bookings.test.ts` |
| 21 sampai 24 | `tests/concurrency.test.ts` (FR-X1 sampai X8, permintaan paralel nyata) |

## Bug katalog
`tests/bugs.test.ts`: tiap dari 18 bug benar saat mati, salah saat hidup, dan tidak ada ID bug di `src/app` atau pesan i18n. Langkah memicu ada di `facilitator/bugs.md`. Belum ada penguji manusia yang mencoba menemukan bug lewat UI.

## Aksesibilitas (Fase 7)
`e2e/a11y.spec.ts`, lebar 360 px: axe-core (WCAG 2.0/2.1 A dan AA) tanpa pelanggaran, dan tanpa scroll horizontal, pada `/flights` (form dan hasil transit), `/login`, `/register`, `/manage`, `/help`, 404, `/account/bookings`, `/admin/bookings`, `/admin/qa`, pesanan `PENDING` dan `TICKETED`, e-ticket, dan detail admin. Login lewat keyboard saja berhasil dan fokus tidak dihilangkan. Watermark "TEST ONLY" (dekoratif, `aria-hidden`) dikecualikan dari cek kontras.
Tidak tercakup: pembaca layar sungguhan, zoom 200%, mode kontras tinggi, halaman refund ditolak/ditolak admin, dan status sesi habis di tengah pengisian form. Axe menangkap sekitar sepertiga masalah WCAG, jadi ini bukan sertifikasi.
