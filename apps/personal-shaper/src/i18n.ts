/**
 * UI strings. Hebrew first; English is in place from day one (D-17).
 * The texts live in locales/*.json: the Hebrew file is the only place in the
 * repository where Hebrew text is expected (see the gate's encoding check).
 */
import en from './locales/en.json';
import he from './locales/he.json';

export type Lang = 'he' | 'en';

export type StringKey = keyof typeof en;

export const STRINGS: Record<Lang, Record<StringKey, string>> = { he, en };

/** The name of what a range rule measures, e.g. G-L: the length. */
export const markName = (ruleId: string) => `rn_${ruleId}` as StringKey;

export const dirOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'he' ? 'rtl' : 'ltr');

/** Fills {name} placeholders. */
export function fill(text: string, params: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/**
 * Evidence tags arrive in the data files' own (Hebrew) form, e.g. the estimate
 * tag. They are matched against the Hebrew locale's ev_* entries, so no Hebrew
 * appears in code, and shown in the current language.
 */
export function evidenceLabel(lang: Lang, tag: string): string {
  const key = (Object.keys(STRINGS.he) as StringKey[]).find(
    (k) => k.startsWith('ev_') && STRINGS.he[k] === tag,
  );
  return key ? STRINGS[lang][key] : tag;
}
