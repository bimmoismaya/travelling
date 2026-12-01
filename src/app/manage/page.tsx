'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

export default function Manage() {
  const t = useTranslations();
  const router = useRouter();
  const [pnr, setPnr] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch('/api/v1/bookings/lookup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pnr, email }) });
    const d = await r.json();
    if (r.ok) return router.push(`/booking/${d.id}`);
    setError(t(`errors.${d.code}`));
  }

  return (
    <form onSubmit={submit} className="card mx-auto flex max-w-sm flex-col gap-3 p-6" data-testid="manage-form">
      <h1>{t('account.manage')}</h1>
      <label>{t('account.pnr')} <input required maxLength={6} className="uppercase" data-testid="manage-pnr" value={pnr} onChange={(e) => setPnr(e.target.value)} /></label>
      <label>{t('account.email')} <input required type="email" data-testid="manage-email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      {error && <p role="alert" data-testid="manage-error">{error}</p>}
      <button className="btn-primary" data-testid="manage-submit">{t('account.find')}</button>
    </form>
  );
}
