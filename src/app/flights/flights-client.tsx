'use client';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { fmtMoney, fmtDuration, fmtTime, fmtTzName, fmtDay, dayKey } from '@/lib/format';

type Money = { amount: number; currency: string };
type Seg = { flight_id: string; flight_no: string; airline: { iata: string; name: string }; origin: { iata: string; city: string; tz: string }; destination: { iata: string; city: string; tz: string }; depart_at: string; arrive_at: string; cabin: string; baggage_kg: number; seats_left: number | null };
type Itin = { flight_ids: string[]; stops: number; segments: Seg[]; layovers: { airport: { iata: string; city: string }; duration_min: number }[]; total_duration_min: number; baggage_kg: number; seats_left: number | null; price_from: Money };
type Result = { items: Itin[]; total: number; schedule_from: string; schedule_until: string };
type Quote = { price: Record<string, Money>; total: Money };

async function api(path: string, body: unknown) {
  const r = await fetch(`/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw data;
  return data;
}

export function FlightsClient({ currency }: { currency: string }) {
  const t = useTranslations('flights');
  const locale = useLocale();
  const money = (m: Money) => fmtMoney(m, locale);
  const hm = (min: number) => fmtDuration(min, locale);
  const te = useTranslations('errors');
  const tb = useTranslations('booking');
  const router = useRouter();
  const sp = useSearchParams();
  const g = (k: string, d = '') => sp.get(k) ?? d;
  const out = g('out'); // itinerary pergi terpilih (id dipisah koma): sedang memilih pulang
  const returning = !!out;

  const [form, setForm] = useState({ from: g('from'), to: g('to'), date: g('date'), ret: g('return'), adult: g('adult', '1'), child: g('child', '0'), infant: g('infant', '0'), cabin: g('cabin', 'economy') });
  const [airports, setAirports] = useState<{ iata: string; city: string; name: string }[]>([]);
  // Hasil terikat pada query-nya; query berubah = hasil lama dianggap basi (tanpa setState sinkron di effect).
  const [state, setState] = useState<{ key: string; res: Result | null; err: string } | null>(null);
  // Error aksi (quote/pesan) terikat pada query-nya, sama seperti hasil dan quote: query berubah = error lama hilang.
  const [actionState, setActionState] = useState<{ key: string; msg: string } | null>(null);
  const [quoteState, setQuote] = useState<{ key: string; ids: string[]; q: Quote } | null>(null);
  const [changed, setChanged] = useState<Money | null>(null);

  const hasSearch = !!(g('from') && g('to') && g('date'));
  const q = sp.toString();
  const fresh = state?.key === q ? state : null;
  const res = fresh?.res ?? null;
  const loading = hasSearch && !fresh;
  const setErr = (msg: string) => setActionState(msg ? { key: q, msg } : null);
  const err = fresh?.err || (actionState?.key === q ? actionState.msg : '');
  const quote = quoteState?.key === q ? quoteState : null;
  const quoteHeading = useRef<HTMLHeadingElement>(null);
  const [clearKey, setClearKey] = useState(0); // input filter tak terkontrol: ganti key supaya nilainya ikut terhapus
  const [outState, setOutState] = useState<{ key: string; it: Itin | null } | null>(null);
  const outKey = returning ? [g('from'), g('to'), g('date'), g('adult', '1'), g('child', '0'), g('infant', '0'), g('cabin', 'economy'), out].join('|') : '';
  const outIt = outState?.key === outKey ? outState.it : null;

  // Quote tampil di bawah kartu yang dipilih; pindahkan fokus ke judulnya supaya jelas apa yang berubah.
  useEffect(() => {
    if (!quote) return;
    quoteHeading.current?.focus();
    quoteHeading.current?.scrollIntoView({ block: 'nearest' });
  }, [quote]);

  useEffect(() => {
    if (!hasSearch) return;
    const p = new URLSearchParams(q);
    const num = (k: string) => Number(p.get(k) ?? 0);
    const filters: Record<string, unknown> = {};
    if (p.get('max_stops')) filters.max_stops = num('max_stops');
    if (p.get('max_price')) filters.max_price = num('max_price');
    if (p.get('airline')) filters.airlines = [p.get('airline')!.toUpperCase()];
    if (p.get('baggage')) filters.baggage = true;
    if (p.get('dfrom') && p.get('dto')) filters.depart_between = [p.get('dfrom'), p.get('dto')];
    const ret = !!p.get('out');
    api('/flights/search', {
      from: ret ? p.get('to') : p.get('from'), to: ret ? p.get('from') : p.get('to'), date: ret ? p.get('return') : p.get('date'),
      passengers: { adult: num('adult') || 1, child: num('child'), infant: num('infant') }, cabin: p.get('cabin') ?? 'economy', currency,
      leg: ret ? 'return' : 'outbound', ...(ret ? { outbound_itinerary: p.get('out')!.split(',') } : {}), filters, sort: p.get('sort') ?? 'cheapest',
    }).then((r) => setState({ key: q, res: r, err: '' })).catch((e) => setState({ key: q, res: null, err: te(e.code ?? 'INTERNAL_ERROR') }));
  }, [q, hasSearch, currency, te]);

  // Layar pulang: ambil lagi itinerary pergi yang dipilih supaya ringkasannya bisa ditampilkan.
  useEffect(() => {
    if (!outKey) return;
    const [from, to, date, adult, child, infant, cabin, ids] = outKey.split('|');
    api('/flights/search', {
      from, to, date, passengers: { adult: Number(adult) || 1, child: Number(child), infant: Number(infant) }, cabin, currency,
      leg: 'outbound', filters: {}, sort: 'cheapest',
    }).then((r: Result) => setOutState({ key: outKey, it: r.items.find((i) => i.flight_ids.join(',') === ids) ?? null }))
      .catch(() => setOutState({ key: outKey, it: null }));
  }, [outKey, currency]);

  const suggest = (v: string) => {
    if (v.trim().length < 2) return setAirports([]);
    fetch(`/api/v1/airports?q=${encodeURIComponent(v)}`).then((r) => r.json()).then((d) => setAirports(d.items ?? []));
  };
  const push = (patch: Record<string, string>) => {
    const p = new URLSearchParams(q);
    for (const [k, v] of Object.entries(patch)) (v ? p.set(k, v) : p.delete(k));
    router.push(`/flights?${p.toString()}`);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const code = (v: string) => (v.match(/^[A-Za-z]{3}\b/)?.[0] ?? v).toUpperCase();
    const p = new URLSearchParams({ from: code(form.from), to: code(form.to), date: form.date, adult: form.adult, child: form.child, infant: form.infant, cabin: form.cabin });
    if (form.ret) p.set('return', form.ret);
    router.push(`/flights?${p.toString()}`);
  };

  const itineraries = () => {
    const last = returning ? [{ trip: 'outbound', flight_ids: out.split(',') }] : [];
    return (ids: string[]) => [...last, { trip: returning ? 'return' : 'outbound', flight_ids: ids }];
  };
  const pax = () => ({ adult: Number(g('adult', '1')), child: Number(g('child')), infant: Number(g('infant')) });
  const choose = async (ids: string[]) => {
    if (g('return') && !returning) return push({ out: ids.join(',') }); // round-trip: pilih pergi dulu
    setErr(''); setChanged(null);
    try {
      const its = itineraries()(ids);
      setQuote({ key: q, ids, q: await api('/flights/quote', { itineraries: its, passengers: pax(), currency }) });
    } catch (e) { setErr(te((e as { code?: string }).code ?? 'INTERNAL_ERROR')); }
  };
  const book = async (total?: Money) => {
    if (!quote) return;
    try {
      const b = await api('/bookings', { itineraries: itineraries()(quote.ids), passengers: pax(), currency, quoted_total: total ?? quote.q.total });
      router.push(`/booking/${b.id}`);
    } catch (e) {
      const x = e as { code?: string; details?: { new_total?: Money } };
      if (x.code === 'PRICE_CHANGED' && x.details?.new_total) setChanged(x.details.new_total);
      else setErr(te(x.code ?? 'INTERNAL_ERROR'));
    }
  };

  const inp = '';
  const dateKey = returning ? 'return' : 'date';
  const dayOnly = (d: string) => fmtDay(`${d}T00:00:00Z`, 'UTC', locale);
  const hasFilters = ['max_stops', 'max_price', 'airline', 'baggage', 'dfrom', 'dto'].some((k) => g(k));
  const clearFilters = () => {
    push({ max_stops: '', max_price: '', airline: '', baggage: '', dfrom: '', dto: '' });
    setClearKey((k) => k + 1);
  };
  const jumpToDate = (target: string) => {
    setForm((f) => ({ ...f, [returning ? 'ret' : 'date']: target }));
    push({ [dateKey]: target });
  };
  const quoteIds = quote?.ids.join(',');
  const quoteInList = !!res && !loading && res.items.some((it) => it.flight_ids.join(',') === quoteIds);
  const quoteBlock = quote && (
    <section data-testid="quote-summary" className="card border-accent p-4 space-y-3" aria-labelledby="quote-h">
      <h2 id="quote-h" ref={quoteHeading} tabIndex={-1} className="font-medium">{t('summary')}</h2>
      <dl className="grid grid-cols-2">
        {([['fare', 'fare_subtotal'], ['tax', 'tax'], ['service', 'service_fee'], ['platform', 'platform_fee']] as const).map(([label, k]) => <div key={k} className="contents"><dt>{tb(label)}</dt><dd data-testid={`quote-${k}`}>{money(quote.q.price[k])}</dd></div>)}
        {quote.q.price.rounding && quote.q.price.rounding.amount !== 0 && <div className="contents"><dt>{tb('rounding')}</dt><dd data-testid="quote-rounding">{money(quote.q.price.rounding)}</dd></div>}
        <dt className="font-semibold">{tb('total')}</dt><dd data-testid="quote-total" className="font-semibold">{money(quote.q.total)}</dd>
      </dl>
      {changed ? (
        <div role="alert" data-testid="price-changed"><p>{t('priceChanged', { total: money(changed) })}</p>
          <button data-testid="accept-new-price" className="btn-primary" onClick={() => book(changed)}>{t('accept')}</button></div>
      ) : (
        <button data-testid="quote-continue" className="btn-primary" onClick={() => book()}>{t('continue')}</button>
      )}
    </section>
  );
  const outside = res && res.total === 0 && (g(returning ? 'return' : 'date') < res.schedule_from || g(returning ? 'return' : 'date') > res.schedule_until);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <h1>{t('title')}</h1>
      <form onSubmit={submit} className="card grid grid-cols-2 gap-3 p-4 md:grid-cols-4" data-testid="search-form">
        <datalist id="airport-list">{airports.map((a) => <option key={a.iata} value={`${a.iata} ${a.city}`}>{a.name}</option>)}</datalist>
        <label>{t('from')}<input data-testid="search-from" list="airport-list" className={`${inp} w-full`} value={form.from} onChange={(e) => { setForm({ ...form, from: e.target.value }); suggest(e.target.value); }} required /></label>
        <label>{t('to')}<input data-testid="search-to" list="airport-list" className={`${inp} w-full`} value={form.to} onChange={(e) => { setForm({ ...form, to: e.target.value }); suggest(e.target.value); }} required /></label>
        <label>{t('date')}<input data-testid="search-date" type="date" className={`${inp} w-full`} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required /></label>
        <label>{t('returnDate')}<input data-testid="search-return-date" type="date" className={`${inp} w-full`} value={form.ret} onChange={(e) => setForm({ ...form, ret: e.target.value })} /></label>
        {(['adult', 'child', 'infant'] as const).map((k) => (
          <label key={k}>{t(k)}<input data-testid={`search-${k}`} type="number" min={k === 'adult' ? 1 : 0} max={9} className={`${inp} w-full`} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
        ))}
        <label>{t('cabin')}<select data-testid="search-cabin" className={`${inp} w-full`} value={form.cabin} onChange={(e) => setForm({ ...form, cabin: e.target.value })}>
          {['economy', 'premium', 'business'].map((c) => <option key={c} value={c}>{t(c)}</option>)}</select></label>
        <button data-testid="search-submit" className="btn-primary col-span-2 md:col-span-4">{t('search')}</button>
      </form>

      {hasSearch && (
        <div key={clearKey} className="grid grid-cols-2 items-end gap-3 md:grid-cols-6" data-testid="filters">
          <label>{t('sort')}<select data-testid="sort-select" className={`${inp} w-full`} value={g('sort', 'cheapest')} onChange={(e) => push({ sort: e.target.value })}>
            {['cheapest', 'fastest', 'earliest'].map((s) => <option key={s} value={s}>{t(s)}</option>)}</select></label>
          <label>{t('maxStops')}<select data-testid="filter-max-stops" className={`${inp} w-full`} value={g('max_stops')} onChange={(e) => push({ max_stops: e.target.value })}>
            <option value="">{t('anyStops')}</option><option value="0">{t('direct')}</option><option value="1">{t('stops1')}</option><option value="2">{t('stops2')}</option></select></label>
          <label>{t('maxPrice')}<input data-testid="filter-max-price" type="number" className={`${inp} w-full`} defaultValue={g('max_price')} onBlur={(e) => push({ max_price: e.target.value })} /></label>
          <label>{t('airline')}<input data-testid="filter-airline" maxLength={2} className={`${inp} w-full`} defaultValue={g('airline')} onBlur={(e) => push({ airline: e.target.value })} /></label>
          <label>{t('departFrom')}<input data-testid="filter-depart-from" type="time" className={`${inp} w-full`} defaultValue={g('dfrom')} onBlur={(e) => push({ dfrom: e.target.value, dto: g('dto', '23:59') })} /></label>
          <label>{t('departTo')}<input data-testid="filter-depart-to" type="time" className={`${inp} w-full`} defaultValue={g('dto')} onBlur={(e) => push({ dto: e.target.value, dfrom: g('dfrom', '00:00') })} /></label>
          <label className="flex items-center gap-1"><input data-testid="filter-baggage" type="checkbox" checked={!!g('baggage')} onChange={(e) => push({ baggage: e.target.checked ? '1' : '' })} />{t('baggage')}</label>
        </div>
      )}

      {returning && (
        <div data-testid="outbound-chosen" className="alert-ok space-y-1">
          <p className="font-medium">{t('outboundChosen')}. {t('chooseReturn')}.</p>
          {outIt && (() => {
            const first = outIt.segments[0];
            const last = outIt.segments[outIt.segments.length - 1];
            return (
              <p data-testid="outbound-summary" className="text-sm tabular-nums">
                {fmtDay(first.depart_at, first.origin.tz, locale)} · {fmtTime(first.depart_at, first.origin.tz, locale)} {first.origin.iata} – {fmtTime(last.arrive_at, last.destination.tz, locale)} {last.destination.iata} · {outIt.stops === 0 ? t('nonstop') : t('stops', { n: outIt.stops })} · {hm(outIt.total_duration_min)} · {money(outIt.price_from)}
              </p>
            );
          })()}
          {g('return') && <p data-testid="return-heading" className="text-sm">{t('returnHeading', { from: g('to'), to: g('from'), date: dayOnly(g('return')) })}</p>}
          <button type="button" className="underline" data-testid="change-outbound" onClick={() => push({ out: '' })}>{t('changeOutbound')}</button>
        </div>
      )}
      {err && <p role="alert" data-testid="error-message" className="alert-error">{err}</p>}
      {loading && <p role="status">{t('loading')}</p>}

      {res && !loading && (
        <section aria-live="polite">
          <p data-testid="results-count" className={`text-sm text-muted${res.total === 0 ? ' sr-only' : ''}`}>{t('results', { n: res.total })}</p>
          {res.total > 0 && <p data-testid="price-from-note" className="text-xs text-muted">{t('priceFromNote')}</p>}
          {res.total === 0 && (
            <div data-testid={outside ? 'schedule-window-message' : 'empty-results'} className="space-y-2">
              <p>{outside ? t('window', { from: dayOnly(res.schedule_from), until: dayOnly(res.schedule_until) }) : hasFilters ? t('emptyFiltered') : t('empty')}</p>
              {outside && (() => {
                const target = g(dateKey) < res.schedule_from ? res.schedule_from : res.schedule_until;
                return <button type="button" data-testid="window-nearest-date" onClick={() => jumpToDate(target)}>{t('windowUseDate', { date: dayOnly(target) })}</button>;
              })()}
              {!outside && hasFilters && <button type="button" data-testid="clear-filters" onClick={clearFilters}>{t('clearFilters')}</button>}
            </div>
          )}
          <ul className="mt-3 space-y-3">
            {res.items.map((it, i) => (
              <Fragment key={it.flight_ids.join()}>
              <li data-testid={`itinerary-${i}`} className="card flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0 flex-1 space-y-2">
                  <p data-testid={`itinerary-${i}-date`} className="text-[0.8125rem] font-medium text-muted">{fmtDay(it.segments[0].depart_at, it.segments[0].origin.tz, locale)}</p>
                  <ul className="space-y-2">
                    {it.segments.map((s, j) => {
                      const departDay = dayKey(s.depart_at, s.origin.tz);
                      const nextDay = dayKey(s.arrive_at, s.destination.tz) !== departDay;
                      const showDay = j > 0 && departDay !== dayKey(it.segments[0].depart_at, it.segments[0].origin.tz);
                      return (
                        <li key={s.flight_id}>
                          {j > 0 && <p data-testid={`layover-${i}-${j}`} className="mb-2 border-l-2 border-dashed border-line pl-2 text-xs text-muted">{t('layover', { city: it.layovers[j - 1].airport.city, min: it.layovers[j - 1].duration_min })}</p>}
                          <div data-testid={`segment-${i}-${j}`} className="space-y-0.5">
                            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <time dateTime={s.depart_at} className="text-lg font-semibold leading-tight tabular-nums">{fmtTime(s.depart_at, s.origin.tz, locale)}</time>
                              <span className="text-[0.8125rem] text-muted">{fmtTzName(s.depart_at, s.origin.tz, locale)}</span>
                              <span className="font-semibold">{s.origin.iata}</span>
                              <span aria-hidden="true" className="inline-block h-px w-5 self-center bg-muted" />
                              <time dateTime={s.arrive_at} className="text-lg font-semibold leading-tight tabular-nums">{fmtTime(s.arrive_at, s.destination.tz, locale)}</time>
                              <span className="text-[0.8125rem] text-muted">{fmtTzName(s.arrive_at, s.destination.tz, locale)}</span>
                              <span className="font-semibold">{s.destination.iata}</span>
                              {nextDay && <span className="text-[0.8125rem] font-medium text-muted">{t('nextDay')}</span>}
                            </p>
                            <p className="text-[0.8125rem] text-muted">{s.airline.name} · {s.flight_no}{showDay && ` · ${fmtDay(s.depart_at, s.origin.tz, locale)}`}</p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                    <span data-testid={`itinerary-${i}-stops`}>{it.stops === 0 ? t('nonstop') : t('stops', { n: it.stops })}</span>
                    <span data-testid={`itinerary-${i}-duration`}>{t('duration')}: {hm(it.total_duration_min)}</span>
                    <span data-testid={`itinerary-${i}-baggage`}>{t('baggageKg', { kg: it.baggage_kg })}</span>
                    {it.seats_left !== null && <span data-testid={`itinerary-${i}-seats-left`} className="font-semibold text-danger">{t('seatsLeft', { n: it.seats_left })}</span>}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4 md:flex-col md:items-end md:justify-center">
                  <span data-testid={`itinerary-${i}-price-from`} className="text-lg font-bold tabular-nums"><span className="mr-1 text-xs font-normal text-muted">{t('priceFrom')}</span>{money(it.price_from)}</span>
                  <button data-testid={`itinerary-${i}-select`} className="btn-primary" onClick={() => choose(it.flight_ids)}>{t('select')}</button>
                </div>
              </li>
              {quoteIds === it.flight_ids.join(',') && <li>{quoteBlock}</li>}
              </Fragment>
            ))}
          </ul>
        </section>
      )}

      {!quoteInList && quoteBlock}
    </div>
  );
}
