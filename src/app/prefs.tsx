import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';
import { setPrefs } from './actions';

const CURRENCIES = ['USD', 'IDR', 'EUR', 'JPY', 'SGD', 'MYR', 'AUD', 'GBP'];

export async function Prefs() {
  const t = await getTranslations();
  const locale = await getLocale();
  const currency = (await cookies()).get('currency')?.value ?? 'IDR';
  return (
    <form action={setPrefs} className="flex items-center gap-2 text-sm">
      <label>
        {t('language')}{' '}
        <select name="locale" defaultValue={locale} data-testid="locale-select" className="border px-1">
          <option value="id">ID</option>
          <option value="en">EN</option>
        </select>
      </label>
      <label>
        {t('currency')}{' '}
        <select name="currency" defaultValue={currency} data-testid="currency-select" className="border px-1">
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <button type="submit" data-testid="prefs-save" className="border px-2">
        OK
      </button>
    </form>
  );
}
