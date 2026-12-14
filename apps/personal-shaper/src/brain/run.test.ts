import { readBoardJson } from '@openshaper/io';
import { getLength } from '@openshaper/kernel';
import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import type { Family } from '../library';
import { docsAvailable, readDoc, readJson } from './docs';
import { runFit } from './run';

describe.skipIf(!docsAvailable)('runFit', () => {
  const family: Family = {
    template: readBoardJson(readDoc('Board-Library/05-Groveler/groveler-ref_v1.0.built.board'))
      .board,
    fitRule: readJson('Board-Library/05-Groveler/groveler.fit.json'),
    rules: readJson('Board-Library/05-Groveler/groveler.rules.json'),
    tail: 'Squash',
  };
  const ref = { level: 'advanced', waves: 'small', paddle: 'average' } as const;

  it('fits an 80 kg rider: geometry passes with no E failure', () => {
    const out = runFit(createBoardStore(), family, { ...ref, weightKg: 80 });
    expect(out.status).toBe('fitted');
    if (out.status !== 'fitted') return;
    expect(out.geometry.fail).toBe(0);
    expect(out.rules.overall).toBe('WARNING');
  }, 30_000);

  it('refuses a beginner before touching the geometry', () => {
    const store = createBoardStore();
    const out = runFit(store, family, { ...ref, weightKg: 80, level: 'beginner' });
    expect(out.status).toBe('refused');
    expect(getLength(store.getState().board!)).toBeCloseTo(167.6, 6);
  });

  it('a 115 kg rider is out of the family and the template is shown again', () => {
    const store = createBoardStore();
    const out = runFit(store, family, { ...ref, weightKg: 115 });
    expect(out.status).toBe('out-of-family');
    expect(getLength(store.getState().board!)).toBeCloseTo(167.6, 6);
  }, 30_000);
});
