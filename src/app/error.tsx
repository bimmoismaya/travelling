'use client';
import { useTranslations } from 'next-intl';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations('error');
  return (
    <div role="alert" className="mx-auto max-w-md space-y-3 text-center" data-testid="error-page">
      <h1>500 · {t('title')}</h1>
      <button onClick={reset} className="btn-primary" data-testid="error-retry">{t('retry')}</button>
    </div>
  );
}
