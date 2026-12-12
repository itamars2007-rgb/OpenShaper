// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The bundled "Retro Fish - Twin Keel" template (`retro-fish.board.json`) is a
 * serialisation of the native board in
 * `packages/kernel/src/test-support/fish-diagnostic.json`.
 *
 * This module only *builds* that text. Writing it to disk is the job of
 * `tools/retro-fish-template.generate.ts`, run on demand; the test
 * `retro-fish-template.test.ts` only compares, so running the test suite never
 * changes a source file.
 */
import { writeBoardJson } from '@openshaper/io';
import type { BezierBoard } from '@openshaper/kernel';

export const RETRO_FISH_MODEL = 'Retro Fish - Twin Keel';

/** Parse the native diagnostic board (tolerating a UTF-8 BOM). */
export function parseFishSource(text: string): BezierBoard {
  return JSON.parse(text.replace(/^\ufeff/, '')) as BezierBoard;
}

/** The exact text the template file is expected to hold. */
export function buildRetroFishTemplateJson(source: BezierBoard): string {
  return writeBoardJson(source, { model: RETRO_FISH_MODEL });
}
