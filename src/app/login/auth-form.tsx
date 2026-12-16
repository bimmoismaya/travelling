'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

/** Form login atau daftar; sukses ke /account/bookings. */
export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const t = useTranslations();
  const router = useRouter();
  const sp = useSearchParams();
  const next = sp.get('next');
  // Hanya path internal: cegah open redirect.
  const dest = next && /^\/(?!\/)/.test(next) ? next : '/account/bookings';
  const [f, setF] = useState({ email: '', password: '', name: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body = mode === 'login' ? { email: f.email, password: f.password } : f;
    const r = await fetch(`/api/v1/auth/${mode}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) return router.push(dest);
    const d = await r.json();
    setError(t(`errors.${d.code}`));
    setBusy(false);
  }

  const set = (k: 'email' | 'password' | 'name') => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const fillDemo = (email: string) => setF({ ...f, email, password: 'Test1234!' });
  return (
    <form onSubmit={submit} className="card mx-auto flex max-w-sm flex-col gap-3 p-6" data-testid={`${mode}-form`}>
      {sp.get('expired') && <p role="status" data-testid="session-expired" className="rounded-ctl bg-[var(--warn-bg)] p-3 text-[var(--warn-ink)]">{t('account.sessionExpired')}</p>}
      <h1>{t(`account.${mode}`)}</h1>
      {mode === 'login' && (
        <div className="rounded-ctl bg-sunken p-3 text-sm" data-testid="demo-accounts">
          <p className="text-muted">{t('account.demoAccounts')}</p>
          <div className="mt-1 flex flex-wrap gap-2">
            <button type="button" className="underline" data-testid="demo-fill-user" onClick={() => fillDemo('user@test.local')}>{t('account.demoUser')}</button>
            <button type="button" className="underline" data-testid="demo-fill-admin" onClick={() => fillDemo('admin@test.local')}>{t('account.demoAdmin')}</button>
          </div>
          <p className="text-muted mt-1">{t('account.demoPassword')}</p>
        </div>
      )}
      {mode === 'register' && (
        <label>{t('account.name')} <input required maxLength={100} data-testid="auth-name" value={f.name} onChange={set('name')} /></label>
      )}
      <label>{t('account.email')} <input required type="email" autoComplete="email" data-testid="auth-email" value={f.email} onChange={set('email')} /></label>
      <label>{t('account.password')} <input required type="password" minLength={mode === 'register' ? 8 : undefined} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} data-testid="auth-password" value={f.password} onChange={set('password')} /></label>
      {error && <p role="alert" data-testid="auth-error">{error}</p>}
      <button disabled={busy} className="btn-primary" data-testid="auth-submit">{t(`account.${mode}`)}</button>
    </form>
  );
}
