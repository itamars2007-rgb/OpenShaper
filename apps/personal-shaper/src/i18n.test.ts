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

describe('fill and evidenceLabel', () => {
  it('fills placeholders and leaves unknown ones', async () => {
    const { fill } = await import('./i18n');
    expect(fill('{a} and {b}', { a: 1 })).toBe('1 and {b}');
  });

  it('maps a data-file evidence tag to the current language', async () => {
    const { evidenceLabel, STRINGS: S } = await import('./i18n');
    expect(evidenceLabel('en', S.he.ev_estimate)).toBe('[estimate]');
    expect(evidenceLabel('he', S.he.ev_science)).toBe(S.he.ev_science);
    expect(evidenceLabel('en', '[unknown]')).toBe('[unknown]');
  });
});
