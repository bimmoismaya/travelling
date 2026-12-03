import { AppError } from '../errors';

const DAY_MS = 86_400_000;

/** FR-R2/R3: >24 jam = 100%, <=24 jam sebelum berangkat = 50%, sudah berangkat = ditolak. Nominal tanpa biaya metode, setengah ke atas. */
export function refundTerms(firstDepartAt: Date, totalAmount: number, now: Date) {
  const left = firstDepartAt.getTime() - now.getTime();
  if (left <= 0) throw new AppError('REFUND_NOT_ALLOWED', 'Penerbangan sudah berangkat');
  const percent = left > DAY_MS ? 100 : 50;
  return { percent, amount: Math.floor((totalAmount * percent + 50) / 100) };
}
