import { getTranslations } from 'next-intl/server';

export default async function Help() {
  const t = await getTranslations('help');
  const items = ['how', 'accounts', 'payButton', 'methods', 'hold'] as const;
  return (
    <div className="mx-auto max-w-2xl space-y-4" data-testid="help-page">
      <h1>{t('title')}</h1>
      {items.map((k) => (
        <section key={k} data-testid={`help-${k}`} className="card space-y-1 p-4">
          <h2>{t(k)}</h2>
          <p className="text-muted">{t(`${k}Body`)}</p>
        </section>
      ))}
    </div>
  );
}
