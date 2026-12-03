'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

type Chaos = { latency_ms: number; error_rate: number; price_drift_pct: number };

export function QaActions({ chaos }: { chaos: Chaos }) {
  const t = useTranslations();
  const router = useRouter();
  const [c, setC] = useState(chaos);
  const [minutes, setMinutes] = useState(15);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function call(path: string, init?: RequestInit) {
    setBusy(true);
    const r = await fetch(`/api/v1/qa${path}`, { ...init, headers: { 'content-type': 'application/json' } });
    setMsg(r.ok ? t('qa.done') : t(`errors.${(await r.json()).code}`));
    setBusy(false);
    router.refresh();
  }
  const num = (k: keyof Chaos) => (e: React.ChangeEvent<HTMLInputElement>) => setC({ ...c, [k]: Number(e.target.value) });
  const inp = '';

  return (
    <div className="mt-4 space-y-4 [&>div]:card [&>div]:p-4">
      <div className="flex gap-2">
        <button disabled={busy} data-testid="qa-reset" onClick={() => confirm(t('qa.confirm')) && call('/reset', { method: 'POST' })}>{t('qa.reset')}</button>
        <button disabled={busy} data-testid="qa-seed" onClick={() => confirm(t('qa.confirm')) && call('/seed', { method: 'POST' })}>{t('qa.seed')}</button>
      </div>
      <div className="flex items-end gap-3 [&_label]:flex-1">
        <label>{t('qa.advance')} <input type="number" min={1} max={10080} className={inp} data-testid="qa-minutes" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></label>
        <button disabled={busy} className="btn-primary" data-testid="qa-advance" onClick={() => call('/time/advance', { method: 'POST', body: JSON.stringify({ minutes }) })}>{t('qa.advanceBtn')}</button>
      </div>
      <fieldset className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
        <legend>{t('qa.chaos')}</legend>
        <label>{t('qa.latency')} <input type="number" min={0} max={10000} className={inp} data-testid="qa-latency" value={c.latency_ms} onChange={num('latency_ms')} /></label>
        <label>{t('qa.errorRate')} <input type="number" min={0} max={1} step={0.05} className={inp} data-testid="qa-error-rate" value={c.error_rate} onChange={num('error_rate')} /></label>
        <label>{t('qa.drift')} <input type="number" min={-50} max={100} className={inp} data-testid="qa-drift" value={c.price_drift_pct} onChange={num('price_drift_pct')} /></label>
        <button disabled={busy} className="btn-primary sm:col-span-3" data-testid="qa-chaos-save" onClick={() => call('/chaos', { method: 'PUT', body: JSON.stringify(c) })}>{t('qa.save')}</button>
      </fieldset>
      {msg && <p role="status" data-testid="qa-message" className="alert-ok">{msg}</p>}
    </div>
  );
}
