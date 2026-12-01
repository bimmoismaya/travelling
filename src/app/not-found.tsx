import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

export default async function NotFound() {
  const t = await getTranslations('notFound');
  return (
    <div className="mx-auto max-w-md space-y-3 text-center" data-testid="not-found">
      <h1>404 · {t('title')}</h1>
      <Link href="/" className="underline" data-testid="go-home">{t('home')}</Link>
    </div>
  );
}
