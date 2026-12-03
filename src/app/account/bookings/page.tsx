'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type Item = { id: string; pnr: string; status: string; route: string; depart_at: string; total: { amount: number; currency: string } };
type Data = { items: Item[]; page: number; page_size: number; total: number };
const STATUSES = ['PENDING', 'TICKETED', 'EXPIRED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUNDED'];

export default function MyBookings() {
  const t = useTranslations();
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    const p = new URLSearchParams({ page: String(page) });
    if (status) p.set('status', status);
    fetch(`/api/v1/me/bookings?${p}`).then(async (r) => (r.status === 401 ? router.push('/login?expired=1&next=/account/bookings') : setData(await r.json())));
  }, [status, page, router]);

  async function logout() {
    await fetch('/api/v1/auth/logout', { method: 'POST' });
    router.push('/login');
  }

  const last = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  return (
    <div className="mx-auto max-w-3xl" data-testid="account-bookings">
      <div className="flex items-center justify-between">
        <h1>{t('account.mine')}</h1>
        <button onClick={logout} data-testid="logout">{t('account.logout')}</button>
      </div>
      <select aria-label="status" className="my-3 !w-auto" data-testid="account-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="">{t('account.all')}</option>
        {STATUSES.map((s) => <option key={s}>{s}</option>)}
      </select>
      {data?.items.length === 0 && <p>{t('account.empty')}</p>}
      <ul className="card divide-y divide-line">
        {data?.items.map((i) => (
          <li key={i.id} data-testid="account-booking-row" className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <Link href={`/booking/${i.id}`} data-testid="account-booking-link">{i.pnr}</Link>
            <span data-testid="account-booking-status" className="status-pill" data-status={i.status}>{i.status}</span>
            <span>{i.route}</span>
            <span>{i.total.amount} {i.total.currency}</span>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center gap-3 text-sm">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)} data-testid="account-prev">{t('account.prev')}</button>
        <span>{page}/{last}</span>
        <button disabled={page >= last} onClick={() => setPage(page + 1)} data-testid="account-next">{t('account.next')}</button>
      </div>
    </div>
  );
}
