import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';

export const LOCALES = ['id', 'en'] as const;

// localePrefix 'never': bahasa hanya dari cookie `locale`.
export default getRequestConfig(async () => {
  const c = (await cookies()).get('locale')?.value;
  const locale = (LOCALES as readonly string[]).includes(c ?? '') ? (c as string) : 'id';
  return { locale, messages: (await import(`../../messages/${locale}.json`)).default };
});
