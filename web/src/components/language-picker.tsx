// Language buttons for screens without a signed-in user (login, register, MFA). Works without JavaScript.
import { setLanguageAction } from '@/app/actions/i18n';
import { LOCALES, LOCALE_NAMES } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { cx } from './ui';

export async function LanguagePicker() {
  const t = await getT();
  return (
    <form action={setLanguageAction} aria-label={t('lang.choose')} className="flex flex-wrap justify-center gap-2">
      {LOCALES.map((l) => (
        <button key={l} name="lang" value={l} lang={l} aria-pressed={l === t.locale}
          className={cx('min-h-11 rounded-full px-4 text-sm font-semibold transition active:scale-95',
            l === t.locale ? 'bg-saffron-500 text-brand-900' : 'border border-white/25 text-white hover:bg-white/10')}>
          {LOCALE_NAMES[l]}
        </button>
      ))}
    </form>
  );
}
