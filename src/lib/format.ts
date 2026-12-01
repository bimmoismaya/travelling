// Format tampilan (FR-C2): aman dipakai di klien dan server.
export type Money = { amount: number; currency: string };

// Mata uang tanpa satuan desimal; sama dengan minor_units di tabel fx_rates.
const MINOR0 = new Set(['IDR', 'JPY']);

export const fmtMoney = (m: Money, locale?: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: m.currency }).format(m.amount / (MINOR0.has(m.currency) ? 1 : 100));

/** Waktu dinding di zona bandara, dengan singkatan zona agar tidak ambigu. */
export const fmtDateTime = (iso: string, tz: string, locale = 'id') =>
  new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'id-ID', {
    timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  }).format(new Date(iso));

export const fmtDuration = (min: number) => `${Math.floor(min / 60)}j ${min % 60}m`;
