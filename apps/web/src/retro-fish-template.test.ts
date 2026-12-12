// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Retro Fish template is checked here, never written: this test reads its
 * inputs and asserts, so a test run leaves `retro-fish.board.json` untouched.
 * To regenerate the template after a deliberate change to the source board, run
 * `pnpm --filter @openshaper/web exec vitest run --config vitest.templates.config.ts`
 * and review the diff before committing it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readBoardJson } from '@openshaper/io';
import { getVolume } from '@openshaper/kernel';
import { describe, expect, it } from 'vitest';
import { buildRetroFishTemplateJson, parseFishSource } from './retro-fish-template';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

// Line endings depend on the checkout (CRLF on Windows without attributes), so
// they are not part of what the template means.
const normalise = (text: string): string => text.replace(/^\ufeff/, '').replace(/\r\n/g, '\n');

describe('Retro Fish template', () => {
  const source = parseFishSource(
    read('../../../packages/kernel/src/test-support/fish-diagnostic.json'),
  );
  const expected = buildRetroFishTemplateJson(source);

  it('round-trips the native geometry and fins through the board format', () => {
    const restored = readBoardJson(expected).board;

    expect(getVolume(restored)).toBeCloseTo(getVolume(source), 5);
    expect(restored.fins).toEqual(source.fins);
    expect(restored.outline.knots).toEqual(source.outline.knots);
    expect(restored.bottom.knots).toEqual(source.bottom.knots);
    expect(restored.deck.knots).toEqual(source.deck.knots);
  });

  it('matches the bundled retro-fish.board.json exactly', () => {
    expect(normalise(read('./retro-fish.board.json'))).toBe(normalise(expected));
  });
});
