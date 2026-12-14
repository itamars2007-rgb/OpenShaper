import { describe, expect, it } from 'vitest';
import { STRINGS, dirOf } from './i18n';

describe('i18n', () => {
  it('has the same keys in every language, none empty', () => {
    const he = Object.keys(STRINGS.he).sort();
    expect(Object.keys(STRINGS.en).sort()).toEqual(he);
    for (const lang of ['he', 'en'] as const) {
      for (const v of Object.values(STRINGS[lang])) expect(v.trim()).not.toBe('');
    }
  });

  it('sets the text direction', () => {
    expect(dirOf('he')).toBe('rtl');
    expect(dirOf('en')).toBe('ltr');
  });
});
