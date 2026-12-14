import { join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_FILES, resolveLibraryFile } from './library';

const ROOT = normalize('/docs/Personal-Shaper');

describe('resolveLibraryFile', () => {
  it('serves every allowed file', () => {
    for (const rel of ALLOWED_FILES) {
      expect(resolveLibraryFile(ROOT, '/library/' + rel)).toBe(normalize(join(ROOT, rel)));
    }
  });

  it('ignores a query string', () => {
    const rel = ALLOWED_FILES[0]!;
    expect(resolveLibraryFile(ROOT, `/library/${rel}?t=1`)).toBe(normalize(join(ROOT, rel)));
  });

  it.each([
    '/library/Rider-Profiles/rider-01.json',
    '/library/Board-Library/05-Groveler/../../Rider-Profiles/rider-01.json',
    '/library/Board-Library%2F..%2FRider-Profiles%2Frider-01.json',
    '/library/Board-Library\\05-Groveler\\groveler.rules.json',
    '/library//etc/passwd',
    '/library/',
    '/library/%E0%A4%A',
    '/other/Board-Library/05-Groveler/groveler.rules.json',
  ])('refuses %s', (url) => {
    expect(resolveLibraryFile(ROOT, url)).toBeNull();
  });
});
