import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { activeBugCount } from '@/lib/bugs';
import { getSession } from '@/lib/auth';
import { now } from '@/lib/clock';
import { qaMode } from '@/lib/env';
import { getChaos } from '@/lib/qa';
import { QaActions } from './qa-actions';

export const dynamic = 'force-dynamic';

// Hanya QA_MODE=true dan admin; selain itu 404. Hanya jumlah bug, tidak pernah nama.
export default async function QaPanel() {
  if (!qaMode()) notFound();
  const cookie = (await headers()).get('cookie') ?? '';
  const { session } = await getSession(new Request('http://local', { headers: { cookie } }));
  if (session?.role !== 'admin') notFound();
  const t = await getTranslations('qa');
  const chaos = await getChaos();
  return (
    <div className="mx-auto max-w-xl space-y-2" data-testid="qa-panel">
      <h1>{t('title')}</h1>
      <p data-testid="qa-bug-count" className="text-muted">{t('bugs', { n: activeBugCount() })}</p>
      <p data-testid="qa-now" className="font-mono text-sm text-muted">{t('now', { t: (await now()).toISOString() })}</p>
      <QaActions chaos={chaos} />
    </div>
  );
}
