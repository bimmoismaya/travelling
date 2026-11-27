import './globals.css';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Prefs } from './prefs';

export const metadata = { title: 'Flight Ticket Sandbox' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const t = await getTranslations();
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>
          <div role="note" data-testid="sandbox-banner" className="bg-yellow-300 px-4 py-1 text-center text-sm font-medium">
            {t('banner')}
          </div>
          <header className="flex items-center justify-between border-b px-4 py-2">
            <span className="font-semibold">{t('title')}</span>
            <Prefs />
          </header>
          <main className="p-4">{children}</main>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
