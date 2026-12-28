import { createBoardStore } from '@openshaper/store';
import { describe, expect, it } from 'vitest';
import { buildFamily, offeredEntries } from '../library';
import { Session } from '../session';
import { chooseFamily, type Candidate } from './choose';
import { docsAvailable, familiesFromDocs, grovelerFromDocs, readDoc } from './docs';
import type { FamilyIndex, FitRule, RiderAnswers } from './types';

const N = { volume: 1, evidence: '', why: '' };

const rule = (refuse: FitRule['refuse'], weight: [number, number] = [45, 130]): FitRule => ({
  schema: 'personal-shaper.fit-rule',
  family: 'x',
  version: '1',
  anchors: [
    { kg: 65, lengthCm: 163, widthCm: 49, volumeL: 26 },
    { kg: 95, lengthCm: 178, widthCm: 53, volumeL: 35 },
  ],
  anchorsSource: '',
  anchorsEvidence: '',
  weightRangeKg: weight,
  factors: {
    level: { beginner: N, intermediate: N, advanced: N, expert: N },
    paddle: { weak: N, average: N, strong: N },
    waves: { small: N, medium: N, big: N },
  },
  refuse,
});

const rider: RiderAnswers = { weightKg: 80, level: 'advanced', waves: 'medium', paddle: 'average' };

describe('chooseFamily', () => {
  const a: Candidate = { id: 'a', fitRule: rule({}), prefer: { waves: ['small'] } };
  const b: Candidate = { id: 'b', fitRule: rule({}), prefer: { waves: ['medium'] } };
  const noBeginners: Candidate = { id: 'c', fitRule: rule({ level: { beginner: 'no' } }) };

  it('picks the candidate with the most preferred answers', () => {
    const c = chooseFamily([a, b], rider);
    expect(c.chosen).toBe('b');
    expect(c.considered).toEqual([
      { id: 'a', eligible: true, matches: [] },
      { id: 'b', eligible: true, matches: ['waves'] },
    ]);
  });

  it('breaks a tie by index order, and is the same every time', () => {
    const small = { ...rider, waves: 'big' as const };
    expect(chooseFamily([a, b], small).chosen).toBe('a');
    expect(chooseFamily([b, a], small).chosen).toBe('b');
    expect(chooseFamily([a, b], rider)).toEqual(chooseFamily([a, b], rider));
  });

  it('gives the reason a family cannot take the rider', () => {
    const c = chooseFamily([noBeginners, b], { ...rider, level: 'beginner' });
    expect(c.chosen).toBe('b');
    expect(c.considered[0]).toEqual({ id: 'c', eligible: false, reason: 'level' });
    const heavy = chooseFamily([{ id: 'w', fitRule: rule({}, [45, 90]) }], {
      ...rider,
      weightKg: 100,
    });
    expect(heavy).toEqual({
      chosen: null,
      considered: [{ id: 'w', eligible: false, reason: 'weight' }],
    });
  });
});

describe('the family index', () => {
  const index: FamilyIndex = {
    schema: 'personal-shaper.family-index',
    version: '1',
    families: [
      { id: 'v', name: 'V', status: 'validated', board: 'b', spec: 's', fit: 'f', rules: 'r' },
      { id: 'p', name: 'P', status: 'planned' },
      { id: 'half', name: 'H', status: 'validated', board: 'b' },
    ],
  };

  it('offers only validated families with all their files', () => {
    expect(offeredEntries(index).map((e) => e.id)).toEqual(['v']);
  });

  it.skipIf(!docsAvailable)('trusts the spec, not the index: a draft spec is not offered', () => {
    const G = 'Board-Library/05-Groveler/';
    const spec = JSON.parse(readDoc(G + 'groveler-ref_v1.0.spec.json'));
    spec.meta.status = 'draft';
    const texts = {
      board: readDoc(G + 'groveler-ref_v1.0.built.board'),
      spec: JSON.stringify(spec),
      fit: readDoc(G + 'groveler.fit.json'),
      rules: readDoc(G + 'groveler.rules.json'),
    };
    expect(buildFamily(index.families[0]!, texts)).toBeNull();
  });
});

describe.skipIf(!docsAvailable)('the library on disk', () => {
  it('offers Groveler and no planned family', () => {
    expect(familiesFromDocs().map((f) => f.id)).toEqual(['groveler']);
  });

  it('a session records the chosen family and why', () => {
    const s = new Session(createBoardStore(), [grovelerFromDocs()]);
    s.fit({ weightKg: 80, level: 'advanced', waves: 'small', paddle: 'average' });
    const st = s.get();
    expect(st.familyId).toBe('groveler');
    expect(st.choice).toEqual({
      chosen: 'groveler',
      considered: [{ id: 'groveler', eligible: true, matches: ['waves'] }],
    });
    s.reset();
    expect(s.get().choice).toBeNull();
  }, 30_000);
});
