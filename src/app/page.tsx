import { getTranslations } from 'next-intl/server';

export default async function Home() {
  const t = await getTranslations();
  return <p data-testid="home-placeholder">{t('home')}</p>;
}
