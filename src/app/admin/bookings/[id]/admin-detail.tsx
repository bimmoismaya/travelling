'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

type Money = { amount: number; currency: string };
type Detail = {
  pnr: string; status: string; contact: { email: string; phone: string } | null;
  segments: { position: number; layover_min: number | null; flight: { flight_no: string; origin: { iata: string }; destination: { iata: string }; depart_at: string } }[];
  passengers: { position: number; first_name: string; last_name: string; passport_masked: string | null }[];
  price: { total: Money };
  payment: { method: string; status: string; amount: Money; surcharge_amount: Money } | null;
  refund: { reason: string; percent: number; amount: Money } | null;
  history: { from_status: string | null; to_status: string; actor_type: string; reason: string | null; created_at: string }[];
};

export function AdminDetail({ id }: { id: string }) {
  const t = useTranslations();
  const [b, setB] = useState<Detail | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/v1/admin/bookings/${id}`);
    const d = await r.json();
    if (r.ok) setB(d); else setError(t(`errors.${d.code}`));
  }, [id, t]);
  useEffect(() => {
    fetch(`/api/v1/admin/bookings/${id}`).then(async (r) => {
      const d = await r.json();
      if (r.ok) setB(d); else setError(t(`errors.${d.code}`));
    });
  }, [id, t]);

  async function decide(kind: 'approve' | 'reject') {
    setBusy(true);
    const r = await fetch(`/api/v1/admin/bookings/${id}/refund/${kind}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: kind === 'reject' ? JSON.stringify({ reason }) : undefined,
    });
    const d = await r.json();
    setError(r.ok ? '' : t(`errors.${d.code}`));
    await load();
    setBusy(false);
  }

  if (!b) return <div className="mx-auto max-w-3xl">{error && <p role="alert" className="alert-error">{error}</p>}</div>;
  const m = (x: Money) => `${x.amount} ${x.currency}`;
  return (
    <div className="mx-auto max-w-3xl space-y-3" data-testid="admin-booking-detail">
      <Link href="/admin/bookings" className="text-sm">{t('admin.back')}</Link>
      <h1><span className="font-mono">{b.pnr}</span> <span className="status-pill align-middle" data-status={b.status} data-testid="admin-detail-status">{b.status}</span></h1>
      {error && <p role="alert" className="alert-error">{error}</p>}
      <p data-testid="admin-detail-total" className="text-lg font-semibold tabular-nums">{m(b.price.total)}</p>
      <h2 className="mt-5 border-b border-line pb-1">{t('admin.contact')}</h2>
      <p>{b.contact ? `${b.contact.email} ${b.contact.phone}` : '-'}</p>
      <h2 className="mt-5 border-b border-line pb-1">{t('admin.passengers')}</h2>
      {b.passengers.map((p) => <p key={p.position}>{p.first_name} {p.last_name} {p.passport_masked}</p>)}
      <h2 className="mt-5 border-b border-line pb-1">{t('admin.segments')}</h2>
      {b.segments.map((s) => (
        <p key={s.position} data-testid="admin-segment">
          {s.flight.flight_no} {s.flight.origin.iata}-{s.flight.destination.iata} {s.flight.depart_at}
          {s.layover_min !== null && <span data-testid="admin-layover"> ({t('admin.layover', { min: s.layover_min })})</span>}
        </p>
      ))}
      <h2 className="mt-5 border-b border-line pb-1">{t('admin.payment')}</h2>
      {b.payment ? <p data-testid="admin-payment">{b.payment.method} {b.payment.status} {m(b.payment.amount)} (+{m(b.payment.surcharge_amount)})</p> : <p>-</p>}
      {b.refund && <p data-testid="admin-refund">{t('admin.refund')}: {b.refund.percent}% {m(b.refund.amount)} - {b.refund.reason}</p>}
      {b.status === 'REFUND_REQUESTED' && (
        <div className="flex flex-wrap items-center gap-2">
          <button disabled={busy} className="btn-primary" onClick={() => decide('approve')} data-testid="admin-approve">{t('admin.approve')}</button>
          <input aria-label={t('admin.reason')} placeholder={t('admin.reason')} className="min-w-0 flex-1" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="admin-reject-reason" />
          <button disabled={busy || !reason.trim()} onClick={() => decide('reject')} data-testid="admin-reject">{t('admin.reject')}</button>
        </div>
      )}
      <h2 className="mt-5 border-b border-line pb-1">{t('admin.history')}</h2>
      <ul className="space-y-1 text-sm text-muted">{b.history.map((h, i) => <li key={i} data-testid="admin-history-row">{h.created_at} {h.from_status ?? '-'} → {h.to_status} ({h.actor_type}){h.reason ? ` ${h.reason}` : ''}</li>)}</ul>
    </div>
  );
}
