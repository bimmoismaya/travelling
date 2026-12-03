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

const dateLocale = (locale: string) => (locale === 'en' ? 'en-GB' : 'id-ID');

/** Jam dinding di zona bandara, tanpa tanggal. */
export const fmtTime = (iso: string, tz: string, locale = 'id') =>
  new Intl.DateTimeFormat(dateLocale(locale), { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** Singkatan zona waktu bandara (mis. WIB, WITA). */
export const fmtTzName = (iso: string, tz: string, locale = 'id') =>
  new Intl.DateTimeFormat(dateLocale(locale), { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName')?.value ?? tz;

/** Tanggal di zona bandara dengan hari singkat. */
export const fmtDay = (iso: string, tz: string, locale = 'id') =>
  new Intl.DateTimeFormat(dateLocale(locale), { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));

/** Kunci tanggal kalender (YYYY-MM-DD) di zona bandara, untuk membandingkan hari. */
export const dayKey = (iso: string, tz: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });

export const fmtDuration = (min: number, locale = 'id') => `${Math.floor(min / 60)}${locale === 'en' ? 'h' : 'j'} ${min % 60}m`;
