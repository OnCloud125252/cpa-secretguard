import { element } from './dom.js';
import { activeLocale, languageURL, LOCALE_LABELS, t } from './locale.js';

export function createLanguagePicker() {
  const select = element(
    'select',
    { class: 'button button--small button--ghost', 'aria-label': t('Language', '語言', '语言') },
    Object.entries(LOCALE_LABELS).map(([locale, label]) => element('option', { value: locale, lang: locale }, label)),
  );
  select.value = activeLocale;
  select.addEventListener('change', () => {
    window.location.assign(languageURL(window.location.href, select.value));
    select.value = activeLocale;
  });
  return select;
}
