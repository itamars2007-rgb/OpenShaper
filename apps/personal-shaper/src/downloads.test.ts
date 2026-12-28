import { readBoardJson } from '@openshaper/io';
import { getLength } from '@openshaper/kernel';
import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import { docsAvailable, readDoc, readJson } from './brain/docs';
import { runFit } from './brain/run';
import { boardFileName, boardFileText, DESIGNER, fileMeta } from './downloads';
import type { Family } from './library';

describe.skipIf(!docsAvailable)('downloads', () => {
  const family: Family = {
    template: readBoardJson(readDoc('Board-Library/05-Groveler/groveler-ref_v1.0.built.board'))
      .board,
    fitRule: readJson('Board-Library/05-Groveler/groveler.fit.json'),
    rules: readJson('Board-Library/05-Groveler/groveler.rules.json'),
    tail: 'Squash',
  };

  it('writes a .board that reads back as the same board, with no rider data', () => {
    const store = createBoardStore();
    const out = runFit(store, family, {
      weightKg: 80,
      level: 'advanced',
      waves: 'small',
      paddle: 'average',
    });
    expect(out.status).toBe('fitted');
    if (out.status !== 'fitted') return;
    const board = store.getState().board!;
    const meta = fileMeta(out.facts);
    expect(boardFileName(meta)).toBe('groveler-170-2cm-31-5l.board');
    const text = boardFileText(board, meta);
    expect(text).not.toMatch(/80 ?kg|weight/i);
    const back = readBoardJson(text);
    expect(getLength(back.board)).toBeCloseTo(getLength(board), 6);
    expect(back.metadata?.designer).toBe(DESIGNER);
    expect(String(back.metadata?.comments)).toMatch(/not tested in the water/i);
  }, 30_000);
});
