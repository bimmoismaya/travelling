# Rubrik penilaian (JANGAN dibagikan ke penguji)

## Poin temuan
| Jenis | Poin |
|---|---|
| Bug katalog tingkat 1 | 1 |
| Bug katalog tingkat 2 | 2 |
| Bug katalog tingkat 3 | 3 |
| Bug nyata di luar katalog (valid, dapat direproduksi) | 2 |

Laporan ganda untuk bug yang sama dihitung sekali (ambil laporan terbaik). Bug di luar katalog yang disepakati sebagai cacat nyata wajib dicatat fasilitator untuk diperbaiki.

## Kualitas laporan (per laporan yang dihitung)
| Skor | Arti |
|---|---|
| 0 | Tidak dapat direproduksi atau tanpa langkah |
| 1 | Cukup: langkah ada, hasil diharapkan atau aktual kurang jelas, bukti minim |
| 2 | Jelas dan lengkap: langkah bernomor, diharapkan vs aktual, lingkungan, bukti (screenshot/log/respons API), tingkat keparahan |

Templat laporan ada di `docs/latihan.md`.

## Bonus cakupan
Sampai +3 poin untuk daftar skenario yang dicoba: nilai batas dan kelas ekuivalensi, status pesanan, API langsung (kode status dan format error), otorisasi, konkurensi, zona waktu dan mata uang, aksesibilitas dasar. 1 poin per tiga area berbeda yang terdokumentasi.

## Catatan penilai
- Poin bug tingkat 3 menuntut bukti perilaku paralel (permintaan serentak) atau urutan API tepat; tangkapan UI saja tidak cukup untuk `race_*`, `double_pay`, dan `expired_payable`.
- Jangan memberi poin untuk hal yang memang di luar cakupan (reset password, verifikasi email, kunci akun, klaim pesanan guest, kode promo, dan lainnya di AGENTS.md bagian 2).
