import { readBoardJson } from '@openshaper/io';
import { createBoardStore } from '@openshaper/store';
import type { BetaContentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { describe, expect, it } from 'vitest';
import { docsAvailable, readDoc, readJson } from '../brain/docs';
import type { Family } from '../library';
import { Session } from '../session';
import { MAX_ROUNDS, runTurn, type ChatReply } from './loop';
import { TOOL_SCHEMAS, executeTool } from './tools';

const ref = { level: 'advanced', waves: 'small', paddle: 'average' } as const;

describe('tool schemas', () => {
  it('are strict, closed and list every property as required', () => {
    for (const t of TOOL_SCHEMAS) {
      expect(t.strict).toBe(true);
      expect(t.input_schema.additionalProperties).toBe(false);
      expect([...t.input_schema.required].sort()).toEqual(
        Object.keys(t.input_schema.properties).sort(),
      );
    }
    expect(TOOL_SCHEMAS.map((t) => t.name)).toEqual([
      'get_board',
      'fit_board',
      'set_dimensions',
      'set_rocker',
    ]);
  });
});

describe.skipIf(!docsAvailable)('agent tools on a session', () => {
  const family: Family = {
    template: readBoardJson(readDoc('Board-Library/05-Groveler/groveler-ref_v1.0.built.board'))
      .board,
    fitRule: readJson('Board-Library/05-Groveler/groveler.fit.json'),
    rules: readJson('Board-Library/05-Groveler/groveler.rules.json'),
    tail: 'Squash',
  };
  const session = new Session(createBoardStore(), family);
  const run = (name: string, input: unknown) => executeTool(session, name, input);
  const board = () =>
    (
      JSON.parse(run('get_board', {}).content) as {
        board?: { lengthCm: number; noseRockerCm: number; volumeL: number };
      }
    ).board;

  it('cannot change a board before a fit', () => {
    expect(run('set_rocker', { noseRockerCm: 10, tailRockerCm: 4 }).isError).toBe(true);
    expect(JSON.parse(run('get_board', {}).content).status).toBe('no-fit-yet');
  });

  it('fits through the same path as the questionnaire', () => {
    const out = run('fit_board', { weightKg: 80, ...ref });
    expect(out.isError).toBe(false);
    expect(board()?.lengthCm).toBe(170.2);
    expect(board()?.volumeL).toBe(31.5);
  }, 30_000);

  it('G-P2: a rocker outside the hard limits is refused and the board is unchanged', () => {
    const before = board();
    const out = run('set_rocker', { noseRockerCm: 14, tailRockerCm: 4.4 });
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/refused/);
    expect(board()).toEqual(before);
  }, 30_000);

  it('G-P2: dimensions outside the hard limits are refused and the board is unchanged', () => {
    const before = board();
    const out = run('set_dimensions', { lengthCm: 195, widthCm: 51.4, volumeL: 31.5 });
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.content).failed.map((f: { id: string }) => f.id)).toContain('G-L');
    expect(board()).toEqual(before);
  }, 30_000);

  it('a rocker inside the limits is applied, and kept through a dimension change', () => {
    expect(run('set_rocker', { noseRockerCm: 10.5, tailRockerCm: 4.2 }).isError).toBe(false);
    expect(board()?.noseRockerCm).toBeCloseTo(10.5, 1);
    const out = run('set_dimensions', { lengthCm: 172, widthCm: 51.4, volumeL: 32 });
    expect(out.isError).toBe(false);
    const b = board();
    expect(b?.lengthCm).toBe(172);
    expect(b?.volumeL).toBe(32);
    expect(b?.noseRockerCm).toBeCloseTo(10.5, 1);
    const st = session.get();
    expect(st.outcome?.status === 'fitted' && st.outcome.plan.steps.at(-1)?.kind).toBe('request');
  }, 60_000);

  it('a beginner is refused by the fit, with the reason', () => {
    run('fit_board', { weightKg: 80, ...ref, level: 'beginner' });
    const s = JSON.parse(run('get_board', {}).content);
    expect(s.status).toBe('refused');
    expect(s.reason).toBe('level');
  });

  it('bad input and unknown tools come back as errors, not throws', () => {
    expect(run('fit_board', { weightKg: 'heavy' }).isError).toBe(true);
    expect(run('draw_curve', {}).isError).toBe(true);
  });
});

describe('runTurn', () => {
  const reply = (content: unknown[], stop: string): ChatReply => ({
    content: content as BetaContentBlock[],
    stop_reason: stop,
    spentUsd: 0.01,
    budgetUsd: 0.5,
  });

  it('runs tools in the browser and sends all results back in one message', async () => {
    const sent: unknown[][] = [];
    const replies = [
      reply(
        [
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', id: 't1', name: 'get_board', input: {} },
          {
            type: 'tool_use',
            id: 't2',
            name: 'set_rocker',
            input: { noseRockerCm: 20, tailRockerCm: 4 },
          },
        ],
        'tool_use',
      ),
      reply([{ type: 'text', text: 'Done.' }], 'end_turn'),
    ];
    const r = await runTurn(
      [],
      'hi',
      async (m) => {
        sent.push([...m]);
        return replies.shift()!;
      },
      (name) => ({ content: name, isError: name === 'set_rocker' }),
    );
    expect(r.stop).toBe('done');
    expect(r.text).toBe('Checking.\n\nDone.');
    expect(r.tools).toEqual(['get_board', 'set_rocker']);
    expect(r.history).toHaveLength(4);
    expect(r.history[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: 'get_board' },
        { type: 'tool_result', tool_use_id: 't2', content: 'set_rocker', is_error: true },
      ],
    });
    expect(sent[1]).toHaveLength(3);
  });

  it('stops after MAX_ROUNDS tool rounds', async () => {
    let n = 0;
    const r = await runTurn(
      [],
      'loop',
      async () => {
        n++;
        return reply([{ type: 'tool_use', id: `t${n}`, name: 'get_board', input: {} }], 'tool_use');
      },
      () => ({ content: '{}', isError: false }),
    );
    expect(r.stop).toBe('rounds');
    expect(n).toBe(MAX_ROUNDS + 1);
  });

  it('reports a refusal', async () => {
    const r = await runTurn(
      [],
      'x',
      async () => reply([], 'refusal'),
      () => ({ content: '', isError: false }),
    );
    expect(r.stop).toBe('refusal');
  });
});
