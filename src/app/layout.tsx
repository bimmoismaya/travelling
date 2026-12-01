import './globals.css';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { Prefs } from './prefs';

export const metadata = { title: 'Flight Ticket Sandbox' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  const t = await getTranslations();
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>
          <div role="note" data-testid="sandbox-banner" className="bg-[var(--warn-bg)] px-4 py-1.5 text-center text-xs font-medium text-[var(--warn-ink)]">
            {t('banner')}
          </div>
          <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line bg-surface px-4 py-3 print:hidden md:px-8">
            <Link href="/" className="text-base font-bold tracking-tight text-ink hover:no-underline">{t('title')}</Link>
            <nav aria-label="Navigasi" className="flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium [&_a]:text-muted [&_a:hover]:text-accent [&_a]:no-underline">
              <Link href="/flights" data-testid="nav-search">{t('nav.search')}</Link>
              <Link href="/manage" data-testid="nav-manage">{t('nav.manage')}</Link>
              <Link href="/account/bookings" data-testid="nav-account">{t('nav.account')}</Link>
              <Link href="/login" data-testid="nav-login">{t('nav.login')}</Link>
              <Link href="/help" data-testid="nav-help">{t('nav.help')}</Link>
            </nav>
            <Prefs />
          </header>
          <main className="px-4 py-8 md:px-8">{children}</main>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
