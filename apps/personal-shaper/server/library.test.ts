import { join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INDEX_FILE, allowedFromIndex, resolveLibraryFile } from './library';

const ROOT = normalize('/docs/Personal-Shaper');

const G = 'Board-Library/05-Groveler/';
const INDEX = JSON.stringify({
  explanations: 'Board-Library/explanations.json',
  families: [
    {
      id: 'groveler',
      status: 'validated',
      board: G + 'groveler-ref_v1.0.built.board',
      spec: G + 'groveler-ref_v1.0.spec.json',
      rules: G + 'groveler.rules.json',
      fit: G + 'groveler.fit.json',
      explain: G + 'groveler.explain.json',
    },
    { id: 'planned', status: 'planned', board: 'Board-Library/02-Daily-Driver/x.board' },
    {
      id: 'bad',
      status: 'validated',
      board: 'Rider-Profiles/rider-01.json',
      spec: 'Board-Library/../Rider-Profiles/rider-01.json',
      rules: '/etc/passwd.json',
      fit: 'Board-Library/x.txt',
      explain: 'Rider-Profiles/rider-01.json',
      extra: 'Board-Library/ok.json',
    },
  ],
});
const ALLOWED = allowedFromIndex(INDEX);

describe('allowedFromIndex', () => {
  it('allows the index and the files of validated families only', () => {
    expect(ALLOWED).toEqual([
      INDEX_FILE,
      'Board-Library/explanations.json',
      G + 'groveler-ref_v1.0.built.board',
      G + 'groveler-ref_v1.0.spec.json',
      G + 'groveler.rules.json',
      G + 'groveler.fit.json',
      G + 'groveler.explain.json',
    ]);
  });

  it('allows only the index when the index is broken', () => {
    expect(allowedFromIndex('not json')).toEqual([INDEX_FILE]);
    expect(allowedFromIndex('null')).toEqual([INDEX_FILE]);
    expect(allowedFromIndex('{"families": 5}')).toEqual([INDEX_FILE]);
    expect(allowedFromIndex('{"explanations": "Rider-Profiles/rider-01.json"}')).toEqual([
      INDEX_FILE,
    ]);
    expect(allowedFromIndex('{"families": [null, 1]}')).toEqual([INDEX_FILE]);
  });
});

describe('resolveLibraryFile', () => {
  it('serves every allowed file', () => {
    for (const rel of ALLOWED) {
      expect(resolveLibraryFile(ROOT, '/library/' + rel, ALLOWED)).toBe(normalize(join(ROOT, rel)));
    }
  });

  it('ignores a query string', () => {
    const rel = ALLOWED[1]!;
    expect(resolveLibraryFile(ROOT, `/library/${rel}?t=1`, ALLOWED)).toBe(
      normalize(join(ROOT, rel)),
    );
  });

  it.each([
    '/library/Rider-Profiles/rider-01.json',
    '/library/Board-Library/05-Groveler/../../Rider-Profiles/rider-01.json',
    '/library/Board-Library%2F..%2FRider-Profiles%2Frider-01.json',
    '/library/Board-Library\\05-Groveler\\groveler.rules.json',
    '/library/Board-Library/02-Daily-Driver/x.board',
    '/library//etc/passwd',
    '/library/',
    '/library/%E0%A4%A',
    '/other/Board-Library/05-Groveler/groveler.rules.json',
  ])('refuses %s', (url) => {
    expect(resolveLibraryFile(ROOT, url, ALLOWED)).toBeNull();
  });
});
