import { headers } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { ctxOf } from '@/lib/access';
import { ticketView } from '@/lib/domain/bookings';
import { AppError } from '@/lib/errors';
import { fmtDateTime, fmtMoney } from '@/lib/format';

export const dynamic = 'force-dynamic';

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations();
  const locale = await getLocale();
  const cookie = (await headers()).get('cookie') ?? '';
  const { ctx } = await ctxOf(new Request('http://local', { headers: { cookie } }));
  let tk;
  try {
    tk = await ticketView(id, ctx);
  } catch (e) {
    if (e instanceof AppError && e.code === 'INVALID_STATE')
      return (
        <p role="alert" data-testid="ticket-unavailable" className="alert-error mx-auto max-w-3xl">
          {t('ticket.unavailable')} <Link href={`/booking/${id}`} className="underline">{t('ticket.back')}</Link>
        </p>
      );
    notFound();
  }
  const m = (x: { amount: number; currency: string }) => fmtMoney(x, locale);
  return (
    <article className="card relative mx-auto max-w-3xl space-y-6 overflow-hidden p-6 md:p-8 print:border-black print:shadow-none" data-testid="ticket">
      <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center text-5xl sm:text-7xl font-black text-muted/20 -rotate-25 select-none" data-testid="ticket-watermark">
        {tk.watermark}
      </div>
      <header className="flex items-center justify-between gap-3 border-b-2 border-dashed border-line pb-4">
        <h1>{t('ticket.title')} <span className="ml-1 rounded-ctl bg-sunken px-2 py-0.5 font-mono tracking-widest" data-testid="ticket-pnr">{tk.pnr}</span></h1>
        <span data-testid="ticket-status" className="status-pill" data-status={tk.status}>{tk.status}</span>
      </header>
      {tk.has_departed && <p className="alert-error font-semibold" data-testid="ticket-departed">{t('ticket.departed')}</p>}
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{t('booking.passengers')}</h2>
        <ul className="space-y-1">
          {tk.passengers.map((p, i) => (
            <li key={i} data-testid={`ticket-passenger-${i}`}>
              {p.name} · {t(`booking.${p.type}`)} · {t('booking.ticketNo')} <span data-testid={`ticket-number-${i}`}>{p.ticket_number}</span>
              {p.passport_masked && <> · <span data-testid={`ticket-passport-${i}`}>{p.passport_masked}</span></>}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{t('booking.segments')}</h2>
        <ul>
          {tk.segments.map((s) => (
            <li key={s.position} data-testid={`ticket-segment-${s.position}`} className="border-b border-line py-3 last:border-0">
              {s.layover_min !== null && <p className="mb-1 text-sm text-muted" data-testid={`ticket-layover-${s.position}`}>{t('booking.layover', { min: s.layover_min })}</p>}
              <p className="font-semibold">{t(`booking.${s.trip}`)} · {s.flight.flight_no} · {s.flight.origin.iata} → {s.flight.destination.iata} · {s.flight.cabin} · {s.flight.baggage_kg} kg</p>
              <p className="text-sm text-muted">{fmtDateTime(s.flight.depart_at, s.flight.origin.tz, locale)} → {fmtDateTime(s.flight.arrive_at, s.flight.destination.tz, locale)}</p>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{t('booking.price')}</h2>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t-2 border-dashed border-line pt-3">
          {([['fare', 'fare_subtotal'], ['tax', 'tax'], ['service', 'service_fee'], ['platform', 'platform_fee']] as const).map(([k, f]) => (
            <div key={k} className="contents"><dt>{t(`booking.${k}`)}</dt><dd data-testid={`ticket-price-${k}`}>{m(tk.price[f])}</dd></div>
          ))}
          {tk.price.rounding.amount !== 0 && <div className="contents"><dt>{t('booking.rounding')}</dt><dd data-testid="ticket-price-rounding">{m(tk.price.rounding)}</dd></div>}
          <dt className="font-semibold">{t('booking.total')}</dt><dd data-testid="ticket-price-total">{m(tk.price.total)}</dd>
          <dt>{t('booking.method')}</dt><dd data-testid="ticket-method">{tk.payment_method}</dd>
          <dt>{t('booking.methodFee')}</dt><dd data-testid="ticket-surcharge">{m(tk.surcharge_amount)}</dd>
          <dt className="font-semibold">{t('booking.paid')}</dt><dd className="font-semibold" data-testid="ticket-total-paid">{m(tk.total_paid)}</dd>
        </dl>
      </section>
      <p className="text-sm text-muted print:hidden">{t('ticket.printHint')}</p>
    </article>
  );
}
