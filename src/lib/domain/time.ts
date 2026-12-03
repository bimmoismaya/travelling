// Konversi waktu dinding lokal <-> UTC (dipakai seed dan pencarian).
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function tzOffsetMs(ts: number, tz: string): number {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map((x) => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000 - (ts % 1000);
}

/** Jam dinding lokal (tanggal + menit sejak tengah malam) di zona tz menjadi epoch UTC (ms). */
export function localToUtc(dateMs: number, minutes: number, tz: string): number {
  const guess = dateMs + minutes * 60_000;
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz);
  return utc;
}


/** Awal hari lokal (tanggal YYYY-MM-DD di zona tz) dan awal hari berikutnya, dalam UTC. */
export function dayRangeUtc(date: string, tz: string): [Date, Date] {
  const d = Date.parse(date + 'T00:00:00Z');
  return [new Date(localToUtc(d, 0, tz)), new Date(localToUtc(d + 86_400_000, 0, tz))];
}
