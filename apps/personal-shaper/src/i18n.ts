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

export const dirOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'he' ? 'rtl' : 'ltr');
