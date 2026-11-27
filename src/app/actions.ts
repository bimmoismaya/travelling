'use server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';

const CURRENCIES = ['USD', 'IDR', 'EUR', 'JPY', 'SGD', 'MYR', 'AUD', 'GBP'];

export async function setPrefs(form: FormData) {
  const jar = await cookies();
  const locale = String(form.get('locale'));
  const currency = String(form.get('currency'));
  const opts = { path: '/', maxAge: 365 * 86400, sameSite: 'lax' as const };
  if (['id', 'en'].includes(locale)) jar.set('locale', locale, opts);
  if (CURRENCIES.includes(currency)) jar.set('currency', currency, opts);
  revalidatePath('/', 'layout');
}
