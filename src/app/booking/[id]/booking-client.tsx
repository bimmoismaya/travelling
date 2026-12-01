'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { fmtMoney, fmtDateTime } from '@/lib/format';

type Money = { amount: number; currency: string };
type Booking = {
  id: string; pnr: string; status: string; hold_expires_at: string; currency: string; is_international: boolean;
  passenger_counts: { adult: number; child: number; infant: number };
  segments: { position: number; trip: string; layover_min: number | null; flight: { flight_no: string; origin: { iata: string; city: string; tz: string }; destination: { iata: string; city: string }; depart_at: string; arrive_at: string; cabin: string; baggage_kg: number } }[];
  contact: { email: string; phone: string } | null;
  passengers: { position: number; type: string; first_name: string; last_name: string; ticket_number: string | null }[];
  price: Record<'fare_subtotal' | 'tax' | 'service_fee' | 'platform_fee' | 'rounding' | 'total', Money>;
  payment: { method: string; amount: Money; surcharge_amount: Money } | null;
  refund: { percent: number; amount: Money } | null;
  refund_decision_reason: string | null;
  has_departed: boolean;
};
type Option = { method: string; name: string; surcharge: Money; total_to_pay: Money; default: boolean };
type Pax = { type: string; first_name: string; last_name: string; dob: string; nationality: string; number: string; expires: string; country: string };

/** Nama field error server -> data-testid input, supaya error ditautkan ke field (FR-U6). */
function testidOf(field: string): string {
  const m = field.match(/^passengers\[(\d+)\]\.(.+)$/);
  if (m) return `passenger-${m[1]}-${m[2].replace(/[._]/g, '-')}`.replace(/passport$/, 'passport-number');
  return field.startsWith('contact.') ? `contact-${field.slice(8)}` : '';
}

async function api(path: string, init?: RequestInit) {
  const r = await fetch(`/api/v1${path}`, { ...init, headers: { 'content-type': 'application/json' } });
  const data = await r.json();
  if (!r.ok) throw data;
  return data;
}

export function BookingClient({ initial, serverNow }: { initial: Booking; serverNow: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const fmt = (m: Money) => fmtMoney(m, locale);
  const [b, setB] = useState(initial);
  const [options, setOptions] = useState<Option[]>([]);
  const [method, setMethod] = useState('platform_balance');
  const [left, setLeft] = useState(Math.max(0, Math.floor((Date.parse(initial.hold_expires_at) - Date.parse(serverNow)) / 1000)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState('');
  const [saved, setSaved] = useState(false);
  const [reason, setReason] = useState('');
  const [email, setEmail] = useState(initial.contact?.email ?? '');
  const [phone, setPhone] = useState(initial.contact?.phone ?? '');
  const c = b.passenger_counts;
  const [pax, setPax] = useState<Pax[]>(() => [
    ...Array(c.adult).fill('adult'), ...Array(c.child).fill('child'), ...Array(c.infant).fill('infant'),
  ].map((type, i) => {
    const p = initial.passengers[i];
    return { type, first_name: p?.first_name ?? '', last_name: p?.last_name ?? '', dob: '', nationality: '', number: '', expires: '', country: '' };
  }));

  const pending = b.status === 'PENDING' && left > 0;
  const complete = !!b.contact && b.passengers.length === c.adult + c.child + c.infant;
  const fail = (e: { code?: string; details?: { field?: string } | null }) => {
    const code = e.code ?? 'INTERNAL_ERROR';
    setError(t(`errors.${code}`));
    const id = testidOf(e.details?.field ?? '');
    setErrorField(id);
    if (id) setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.focus(), 0);
    if (code === 'INVALID_STATE' || code === 'HOLD_EXPIRED') void refresh(); // tab lain sudah mengubah status (FR-U7)
  };
  const ia = (id: string) => (errorField === id ? { 'aria-invalid': true, 'aria-describedby': 'error-message-text' } : {});
  const refresh = useCallback(async () => setB(await api(`/bookings/${initial.id}`)), [initial.id]);

  // Back/bfcache bisa menampilkan status lama: selalu muat ulang status terbaru (FR-U5).
  useEffect(() => {
    const load = () => fetch(`/api/v1/bookings/${initial.id}`).then((r) => (r.ok ? r.json() : null)).then((d) => d && setB(d));
    load();
    const onShow = (e: PageTransitionEvent) => e.persisted && load();
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, [initial.id]);

  const remaining = useRef(left);
  useEffect(() => {
    if (b.status !== 'PENDING') return;
    const tick = setInterval(() => {
      remaining.current = Math.max(0, remaining.current - 1);
      setLeft(remaining.current);
      if (remaining.current === 0) {
        clearInterval(tick);
        void refresh(); // hold habis: server mengedaluwarsakan malas, status jadi EXPIRED
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [b.status, refresh]);
  useEffect(() => {
    if (pending) api(`/bookings/${initial.id}/payment-options`).then((o) => setOptions(o.options)).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, initial.id, b.passengers.length]);

  const savePax = async () => {
    setError(''); setSaved(false); setBusy(true);
    try {
      setB(await api(`/bookings/${b.id}/passengers`, { method: 'PUT', body: JSON.stringify({
        contact: { email, phone },
        passengers: pax.map((p) => ({ type: p.type, first_name: p.first_name, last_name: p.last_name, dob: p.dob, nationality: p.nationality,
          passport: p.number ? { number: p.number, expires: p.expires, country: p.country } : null })),
      }) }));
      setSaved(true);
    } catch (e) { fail(e as never); } finally { setBusy(false); }
  };
  const doPay = async () => {
    setError(''); setBusy(true);
    try { setB(await api(`/bookings/${b.id}/pay`, { method: 'POST', body: JSON.stringify({ method }) })); }
    catch (e) { fail(e as never); if ((e as { code?: string }).code === 'HOLD_EXPIRED') await refresh(); setBusy(false); }
  };
  const doRefund = async () => {
    setError(''); setBusy(true);
    try { setB(await api(`/bookings/${b.id}/refund-request`, { method: 'POST', body: JSON.stringify({ reason }) })); }
    catch (e) { fail(e as never); } finally { setBusy(false); }
  };
  const doCancel = async () => {
    setError(''); setBusy(true);
    try { setB(await api(`/bookings/${b.id}/cancel`, { method: 'POST' })); } catch (e) { fail(e as never); } finally { setBusy(false); }
  };
  const upd = (i: number, k: keyof Pax, v: string) => setPax((a) => a.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  const chosen = options.find((o) => o.method === method);
  const mm = String(Math.floor(left / 60)).padStart(2, '0'), ss = String(left % 60).padStart(2, '0');
  const inp = 'border px-2 py-1 w-full';

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-testid="booking-page">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1>{t('booking.title')} <span data-testid="booking-pnr">{b.pnr}</span></h1>
        <span data-testid="booking-status" className="status-pill" data-status={b.status}>{b.status}</span>
      </header>

      {b.status === 'PENDING' && <p data-testid="hold-countdown" role="timer" className="rounded-ctl bg-[var(--warn-bg)] px-3 py-2 font-medium tabular-nums text-[var(--warn-ink)]">{t('booking.hold')}: {mm}:{ss}</p>}
      {b.status === 'EXPIRED' && (
        <div data-testid="hold-expired" role="alert" className="alert-error space-y-1">
          <p>{t('booking.expired')}. {t('booking.expiredHelp')}</p>
          <Link href="/" data-testid="search-again" className="underline">{t('booking.searchAgain')}</Link>
        </div>
      )}
      {error && <p id="error-message-text" role="alert" data-testid="error-message" className="alert-error">{error}</p>}

      <section aria-labelledby="seg-h" className="card p-4">
        <h2 id="seg-h" className="font-medium">{t('booking.segments')}</h2>
        <ul>
          {b.segments.map((s) => (
            <li key={s.position} data-testid={`segment-${s.position}`} className="border-b border-line py-2 last:border-0">
              {s.layover_min !== null && <p data-testid={`layover-${s.position}`} className="text-sm text-muted">{t('booking.layover', { min: s.layover_min })}</p>}
              <span>{t(`booking.${s.trip}`)} · {s.flight.flight_no} · {s.flight.origin.iata} → {s.flight.destination.iata} · {fmtDateTime(s.flight.depart_at, s.flight.origin.tz, locale)} · {s.flight.cabin}</span>
            </li>
          ))}
        </ul>
      </section>

      {b.status === 'PENDING' && (
        <section aria-labelledby="pax-h" className="space-y-3">
          <h2 id="pax-h" className="font-medium">{t('booking.contact')}</h2>
          <label className="block">{t('booking.email')}<input data-testid="contact-email" {...ia('contact-email')} className={inp} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="block">{t('booking.phone')}<input data-testid="contact-phone" {...ia('contact-phone')} className={inp} value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          <h2 className="font-medium">{t('booking.passengers')}</h2>
          {pax.map((p, i) => (
            <fieldset key={i} className="grid grid-cols-2 gap-3" data-testid={`passenger-${i}`}>
              <legend>{t(`booking.${p.type}`)} {i + 1}</legend>
              <label>{t('booking.firstName')}<input data-testid={`passenger-${i}-first-name`} {...ia(`passenger-${i}-first-name`)} className={inp} value={p.first_name} onChange={(e) => upd(i, 'first_name', e.target.value)} /></label>
              <label>{t('booking.lastName')}<input data-testid={`passenger-${i}-last-name`} {...ia(`passenger-${i}-last-name`)} className={inp} value={p.last_name} onChange={(e) => upd(i, 'last_name', e.target.value)} /></label>
              <label>{t('booking.dob')}<input data-testid={`passenger-${i}-dob`} {...ia(`passenger-${i}-dob`)} type="date" className={inp} value={p.dob} onChange={(e) => upd(i, 'dob', e.target.value)} /></label>
              <label>{t('booking.nationality')}<input data-testid={`passenger-${i}-nationality`} {...ia(`passenger-${i}-nationality`)} maxLength={2} className={inp} value={p.nationality} onChange={(e) => upd(i, 'nationality', e.target.value)} /></label>
              {b.is_international && (<>
                <label>{t('booking.passportNo')}<input data-testid={`passenger-${i}-passport-number`} {...ia(`passenger-${i}-passport-number`)} className={inp} value={p.number} onChange={(e) => upd(i, 'number', e.target.value)} /></label>
                <label>{t('booking.passportExp')}<input data-testid={`passenger-${i}-passport-expires`} {...ia(`passenger-${i}-passport-expires`)} type="date" className={inp} value={p.expires} onChange={(e) => upd(i, 'expires', e.target.value)} /></label>
                <label>{t('booking.passportCountry')}<input data-testid={`passenger-${i}-passport-country`} {...ia(`passenger-${i}-passport-country`)} maxLength={2} className={inp} value={p.country} onChange={(e) => upd(i, 'country', e.target.value)} /></label>
              </>)}
            </fieldset>
          ))}
          <button data-testid="passengers-save" className="" disabled={busy || !pending} onClick={savePax}>{t('booking.save')}</button>
          {saved && <span data-testid="passengers-saved" role="status" className="ml-2">{t('booking.saved')}</span>}
        </section>
      )}

      <section aria-labelledby="price-h" className="card space-y-2 p-4">
        <h2 id="price-h" className="font-medium">{t('booking.price')}</h2>
        <dl className="grid grid-cols-2 gap-x-4">
          {([['fare', 'fare_subtotal'], ['tax', 'tax'], ['service', 'service_fee'], ['platform', 'platform_fee']] as const).map(([k, f]) => (
            <div key={k} className="contents"><dt>{t(`booking.${k}`)}</dt><dd data-testid={`price-${k}`}>{fmt(b.price[f])}</dd></div>
          ))}
          {b.price.rounding.amount !== 0 && <div className="contents"><dt>{t('booking.rounding')}</dt><dd data-testid="price-rounding">{fmt(b.price.rounding)}</dd></div>}
          <div className="contents font-semibold"><dt>{t('booking.total')}</dt><dd data-testid="price-total">{fmt(b.price.total)}</dd></div>
          {pending && chosen && (<>
            <dt>{t('booking.methodFee')}</dt><dd data-testid="price-method-fee">{fmt(chosen.surcharge)}</dd>
            <dt className="font-semibold">{t('booking.totalToPay')}</dt><dd data-testid="price-total-to-pay" className="font-semibold">{fmt(chosen.total_to_pay)}</dd>
          </>)}
          {b.payment && (<>
            <dt>{t('booking.methodFee')}</dt><dd data-testid="price-method-fee">{fmt(b.payment.surcharge_amount)}</dd>
            <dt className="font-semibold">{t('booking.paid')}</dt><dd data-testid="price-total-to-pay" className="font-semibold">{fmt(b.payment.amount)}</dd>
          </>)}
        </dl>
      </section>

      {pending && (
        <section aria-labelledby="pay-h" className="card space-y-3 p-4">
          <h2 id="pay-h" className="font-medium">{t('booking.method')}</h2>
          {options.map((o) => (
            <label key={o.method} className="flex cursor-pointer items-center gap-3 rounded-ctl border border-line p-3 text-ink has-[:checked]:border-accent has-[:checked]:bg-accent-soft" data-testid={`method-${o.method}`}>
              <input type="radio" name="method" value={o.method} checked={method === o.method} onChange={() => setMethod(o.method)} data-testid={`method-${o.method}-radio`} />
              <span>{o.name}</span>
              <span data-testid={`method-${o.method}-surcharge`} className="text-sm text-muted">+{fmt(o.surcharge)}</span>
            </label>
          ))}
          <button data-testid="pay-button" className="btn-primary" disabled={busy || !complete || !chosen} onClick={doPay}>
            {busy ? t('booking.paying') : t('booking.pay')}
          </button>
          <p className="text-sm">{t('booking.paySim')}</p>
          <button data-testid="cancel-button" className="border px-3 py-1" disabled={busy} onClick={doCancel}>{t('booking.cancel')}</button>
        </section>
      )}

      {(b.status === 'TICKETED' || b.status === 'REFUND_REQUESTED') && (
        <section data-testid="ticketed-info" className="alert-ok space-y-2">
          <p>{t('booking.ticketed')}</p>
          {b.has_departed && <p className="font-semibold" data-testid="departed-badge">{t('ticket.departed')}</p>}
          <ul>{b.passengers.map((p) => <li key={p.position} data-testid={`ticket-number-${p.position}`}>{t('booking.ticketNo')}: {p.ticket_number}</li>)}</ul>
          <Link href={`/booking/${b.id}/ticket`} data-testid="view-ticket" className="underline">{t('ticket.view')}</Link>
        </section>
      )}
      {b.status === 'TICKETED' && (
        <section aria-labelledby="refund-h" className="card space-y-3 p-4">
          <h2 id="refund-h" className="font-medium">{t('booking.refundTitle')}</h2>
          <label className="block">{t('booking.refundReason')}<input data-testid="refund-reason" maxLength={500} className={inp} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button data-testid="refund-submit" className="border px-3 py-1" disabled={busy || !reason.trim()} onClick={doRefund}>{t('booking.refundSubmit')}</button>
        </section>
      )}
      {b.status === 'REFUND_REQUESTED' && b.refund && (
        <p data-testid="refund-info">{t('booking.refundPending', { percent: b.refund.percent, amount: fmt(b.refund.amount) })}</p>
      )}
      {b.status === 'TICKETED' && b.refund_decision_reason && (
        <p data-testid="refund-rejected">{t('booking.refundRejected', { reason: b.refund_decision_reason })}</p>
      )}
      {b.status === 'REFUNDED' && <p data-testid="refund-info">{t('booking.refunded')}</p>}
    </div>
  );
}
