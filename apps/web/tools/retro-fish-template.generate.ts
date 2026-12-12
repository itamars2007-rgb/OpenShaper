// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regenerates `src/retro-fish.board.json` from the native Retro Fish board.
 *
 * This is a generator, not a test: the default Vitest run does not collect
 * `*.generate.ts`. Run it only on purpose, from apps/web:
 *
 *   pnpm --filter @openshaper/web exec vitest run --config vitest.templates.config.ts
 *
 * then review `git diff -- apps/web/src/retro-fish.board.json` before committing.
 * It writes only when the content actually changes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { buildRetroFishTemplateJson, parseFishSource } from '../src/retro-fish-template';

const path = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

it('writes src/retro-fish.board.json from the native fish board', () => {
  const source = parseFishSource(
    readFileSync(path('../../../packages/kernel/src/test-support/fish-diagnostic.json'), 'utf8'),
  );
  const json = buildRetroFishTemplateJson(source);
  const target = path('../src/retro-fish.board.json');
  const current = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');

  if (current === json) {
    console.log('retro-fish.board.json is already up to date; nothing written.');
  } else {
    writeFileSync(target, json, 'utf8');
    console.log('retro-fish.board.json regenerated; review the diff before committing.');
  }
  expect(readFileSync(target, 'utf8').replace(/\r\n/g, '\n')).toBe(json);
});
