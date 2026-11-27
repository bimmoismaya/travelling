// Pengecualian tunggal cache memori (PRD 14.1). Memakai jam nyata: ini perlindungan infra, bukan logika bisnis.
const hits = new Map<string, number[]>();

export const LIMITS = { login: 5, search: 60, lookup: 10 } as const;

export function rateLimited(key: string, limit: number, windowMs = 60_000): boolean {
  const t = Date.now();
  const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return true;
  }
  recent.push(t);
  hits.set(key, recent);
  return false;
}
