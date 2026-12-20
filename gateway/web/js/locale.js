export const PRODUCT_NAME = 'SecretGuard';
export const LOCALE_LABELS = { en: 'English', 'zh-TW': '繁體中文', 'zh-CN': '简体中文' };
const STORAGE_KEY = 'secretguard.locale';

function supported(locale) {
  return Object.hasOwn(LOCALE_LABELS, locale);
}

export function selectLocale(requested, saved, preferences = []) {
  if (supported(requested)) return requested;
  if (supported(saved)) return saved;
  for (const preference of preferences) {
    const [language, ...parts] = preference.toLowerCase().split('-');
    if (language === 'en') return 'en';
    if (language !== 'zh') continue;
    if (parts.includes('hant')) return 'zh-TW';
    if (parts.includes('hans')) return 'zh-CN';
    if (parts.some((part) => ['cn', 'sg', 'my'].includes(part))) return 'zh-CN';
    return 'zh-TW';
  }
  return 'en';
}

function browserLocale() {
  if (typeof window === 'undefined') return 'en';
  const requested = new URL(window.location.href).searchParams.get('lang');
  let saved;
  try {
    saved = window.localStorage.getItem(STORAGE_KEY);
    if (supported(requested)) window.localStorage.setItem(STORAGE_KEY, requested);
  } catch {
    // The URL still works when the browser blocks storage in an iframe.
  }
  return selectLocale(requested, saved, window.navigator.languages ?? [window.navigator.language]);
}

export const activeLocale = browserLocale();

export function t(english, traditionalChinese, simplifiedChinese) {
  if (activeLocale === 'zh-CN') return simplifiedChinese;
  return activeLocale === 'zh-TW' ? traditionalChinese : english;
}

export function languageURL(href, locale) {
  const url = new URL(href);
  url.searchParams.set('lang', locale);
  return url.href;
}
