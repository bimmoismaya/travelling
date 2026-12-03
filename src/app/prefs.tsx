import { cookies } from 'next/headers';
import { getLocale, getTranslations } from 'next-intl/server';
import { setPrefs } from './actions';

const CURRENCIES = ['USD', 'IDR', 'EUR', 'JPY', 'SGD', 'MYR', 'AUD', 'GBP'];

export async function Prefs() {
  const t = await getTranslations();
  const locale = await getLocale();
  const currency = (await cookies()).get('currency')?.value ?? 'IDR';
  return (
    <form action={setPrefs} className="flex items-center gap-3 text-sm [&_label]:!flex-row [&_label]:items-center [&_label]:gap-1.5">
      <label className="!flex-row items-center gap-1">
        {t('language')}{' '}
        <select name="locale" defaultValue={locale} data-testid="locale-select" className="!min-h-8 !w-auto !py-1">
          <option value="id">ID</option>
          <option value="en">EN</option>
        </select>
      </label>
      <label>
        {t('currency')}{' '}
        <select name="currency" defaultValue={currency} data-testid="currency-select" className="!min-h-8 !w-auto !py-1">
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <button type="submit" data-testid="prefs-save" className="!min-h-8 !px-3 !py-1">
        OK
      </button>
    </form>
  );
}
