import { AppError } from '../errors';
import { isBugActive } from '../bugs';
import type { Counts } from './pricing';

const bad = (field: string, reason: string) => new AppError('VALIDATION_FAILED', reason, { field, reason });

/** Komposisi penumpang (dijaga di aplikasi, bukan CHECK database). */
export function validateComposition(c: Counts, field = 'passengers'): void {
  const vals = [c.adult, c.child, c.infant];
  if (vals.some((n) => !Number.isInteger(n) || n < 0)) throw bad(field, 'invalid_passengers');
  if (c.adult < 1) throw bad(field, 'no_adult');
  // INTENTIONAL-BUG: infant_gt_adult
  if (c.infant > c.adult && !isBugActive('infant_gt_adult')) throw bad(field, 'infant_exceeds_adult');
  if (c.adult + c.child + c.infant > 9) throw bad(field, 'too_many_passengers');
}

export type PassengerInput = {
  type: 'adult' | 'child' | 'infant'; first_name: string; last_name: string; dob: string; nationality: string;
  passport?: { number: string; expires: string; country: string } | null;
};
export type ContactInput = { email: string; phone: string };
export type PassengerCtx = {
  counts: Counts; isInternational: boolean; now: Date;
  lastDepartDate: string; // tanggal lokal berangkat segmen terakhir pesanan
  lastArriveDate: string; // tanggal tiba segmen terakhir pesanan
};

const NAME = /^[A-Za-z' -]+$/;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);

export function ageOn(dob: string, on: string): number {
  const [by, bm, bd] = dob.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

function addMonths(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

export function validateContact(c: ContactInput | null | undefined): ContactInput {
  const email = c?.email ?? '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('contact.email', 'invalid_email');
  if (!/^\+?\d{8,15}$/.test(c?.phone ?? '')) throw bad('contact.phone', 'invalid_phone');
  return { email, phone: c!.phone };
}

export function validatePassengers(list: PassengerInput[], ctx: PassengerCtx): PassengerInput[] {
  const got: Counts = { adult: 0, child: 0, infant: 0 };
  list.forEach((p) => {
    if (p.type in got) got[p.type]++;
  });
  if (list.length !== ctx.counts.adult + ctx.counts.child + ctx.counts.infant || (['adult', 'child', 'infant'] as const).some((t) => got[t] !== ctx.counts[t]))
    throw bad('passengers', 'composition_mismatch');
  validateComposition(got);

  const today = ctx.now.toISOString().slice(0, 10);
  return list.map((p, i) => {
    const f = (k: string) => `passengers[${i}].${k}`;
    for (const k of ['first_name', 'last_name'] as const) {
      if (p[k].length < 1 || p[k].length > 50 || !NAME.test(p[k])) throw bad(f(k), 'invalid_name');
    }
    if (!validDate(p.dob)) throw bad(f('dob'), 'invalid_date');
    if (p.dob > today) throw bad(f('dob'), 'dob_in_future');
    const age = ageOn(p.dob, ctx.lastDepartDate);
    const ok = p.type === 'adult' ? age >= 12 : p.type === 'child' ? age >= 2 && age <= 11 : age < 2;
    if (!ok) throw bad(f('dob'), 'age_mismatch');
    if (!/^[A-Za-z]{2}$/.test(p.nationality)) throw bad(f('nationality'), 'invalid_country');
    const pp = p.passport;
    if (ctx.isInternational && !pp) throw bad(f('passport'), 'passport_required');
    if (pp) {
      if (!/^[A-Za-z0-9]{6,9}$/.test(pp.number)) throw bad(f('passport.number'), 'invalid_passport_number');
      if (!/^[A-Za-z]{2}$/.test(pp.country)) throw bad(f('passport.country'), 'invalid_country');
      if (!validDate(pp.expires)) throw bad(f('passport.expires'), 'invalid_date');
      if (pp.expires < addMonths(ctx.lastArriveDate, 6)) throw bad(f('passport.expires'), 'passport_expiring');
    }
    return { ...p, nationality: p.nationality.toUpperCase() };
  });
}
