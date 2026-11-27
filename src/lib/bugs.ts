export const BUG_IDS = [
  'infant_gt_adult',
  'return_before_depart',
  'sort_price_text',
  'tz_wrong',
  'jpy_rounding',
  'seat_leak_cancel',
  'double_pay',
  'layover_min_ignored',
  'transit_fee_once',
  'platform_fee_min_ignored',
  'surcharge_wrong_method',
  'expired_payable',
  'refund_no_seat',
  'refund_includes_surcharge',
  'idor_booking',
  'race_oversell',
  'race_pending_limit',
  'race_seat_double_release',
] as const;

export type BugId = (typeof BUG_IDS)[number];

/** Aktif hanya jika ID ada di env BUGS. Default kosong. Jangan pernah mencatat atau mengembalikan isinya. */
export function isBugActive(id: BugId): boolean {
  return (process.env.BUGS ?? '')
    .split(',')
    .map((s) => s.trim())
    .includes(id);
}

export function activeBugCount(): number {
  return BUG_IDS.filter(isBugActive).length;
}
