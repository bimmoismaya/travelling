'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type Item = { id: string; pnr: string; status: string; route: string; depart_at: string; total: { amount: number; currency: string }; contact_email: string | null; owner: string };
type Page = { items: Item[]; page: number; page_size: number; total: number };
const STATUSES = ['PENDING', 'TICKETED', 'EXPIRED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUNDED'];

export function AdminList() {
  const t = useTranslations();
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new URLSearchParams({ page: String(page) });
    if (status) p.set('status', status);
    if (q.trim()) p.set('q', q.trim());
    fetch(`/api/v1/admin/bookings?${p}`)
      .then(async (r) => {
        if (r.status === 401) return router.push('/login?expired=1&next=/admin/bookings');
        if (r.ok) { setError(''); setData(await r.json()); } else setError(t(`errors.${(await r.json()).code}`));
      });
  }, [status, q, page, t, router]);

  const last = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  return (
    <div className="mx-auto max-w-5xl" data-testid="admin-bookings">
      <h1>{t('admin.title')}</h1>
      <div className="my-4 flex flex-wrap gap-3">
        <input aria-label={t('admin.search')} placeholder={t('admin.search')} className="min-w-0 flex-1" data-testid="admin-search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select aria-label="status" className="!w-auto" data-testid="admin-status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">{t('admin.all')}</option>
          {STATUSES.map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      {error && <p role="alert" className="alert-error">{error}</p>}
      {data?.items.length === 0 && <p className="text-muted">{t('admin.empty')}</p>}
      <div className="card overflow-x-auto"><table className="w-full text-sm">
        <tbody>
          {data?.items.map((i) => (
            <tr key={i.id} data-testid="admin-booking-row" className="hover:bg-sunken">
              <td className="font-mono font-semibold"><Link href={`/admin/bookings/${i.id}`} data-testid="admin-booking-link">{i.pnr}</Link></td>
              <td><span data-testid="admin-booking-status" className="status-pill" data-status={i.status}>{i.status}</span></td>
              <td>{i.route}</td>
              <td>{i.contact_email ?? '-'}</td>
              <td>{i.owner}</td>
              <td>{i.total.amount} {i.total.currency}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="mt-4 flex items-center gap-3 text-sm">
        <button disabled={page <= 1} onClick={() => setPage(page - 1)} data-testid="admin-prev">{t('admin.prev')}</button>
        <span>{page}/{last}</span>
        <button disabled={page >= last} onClick={() => setPage(page + 1)} data-testid="admin-next">{t('admin.next')}</button>
      </div>
    </div>
  );
}
