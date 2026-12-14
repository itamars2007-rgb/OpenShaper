import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { describe, expect, it } from 'vitest';
import { docsAvailable, DOCS_DIR } from '../src/brain/docs';
import { chatMiddleware, costUsd, systemPrompt, type ChatConfig } from './chat';

const usage = (o: Partial<BetaUsage>) =>
  ({
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    ...o,
  }) as BetaUsage;

describe('costUsd', () => {
  it('prices Sonnet 5.5 input, output, cache writes and reads', () => {
    expect(costUsd('claude-sonnet-5-5', usage({ input_tokens: 1e6 }))).toBeCloseTo(2, 9);
    expect(costUsd('claude-sonnet-5-5', usage({ output_tokens: 1e6 }))).toBeCloseTo(10, 9);
    expect(costUsd('claude-sonnet-5-5', usage({ cache_creation_input_tokens: 1e6 }))).toBeCloseTo(
      2.5,
      9,
    );
    expect(costUsd('claude-sonnet-5-5', usage({ cache_read_input_tokens: 1e6 }))).toBeCloseTo(
      0.1,
      9,
    );
  });
  it('charges an unknown model at the safe, high price', () => {
    expect(costUsd('some-new-model', usage({ output_tokens: 1e6 }))).toBe(50);
  });
});

function call(
  cfg: ChatConfig,
  init: { method?: string; url?: string; origin?: string; body?: string },
) {
  const req = new EventEmitter() as IncomingMessage;
  Object.assign(req, {
    method: init.method ?? 'POST',
    url: init.url ?? '/api/chat',
    headers: init.origin ? { origin: init.origin } : {},
    destroy() {},
  });
  return new Promise<{ status: number; body: Record<string, unknown> | null; next: boolean }>(
    (done) => {
      const res = {
        statusCode: 0,
        setHeader() {},
        end(text: string) {
          done({ status: res.statusCode, body: JSON.parse(text), next: false });
        },
      } as unknown as ServerResponse & { statusCode: number };
      void chatMiddleware(cfg)(req, res, () => done({ status: 0, body: null, next: true }));
      setTimeout(() => {
        if (init.body !== undefined) req.emit('data', Buffer.from(init.body));
        req.emit('end');
      }, 0);
    },
  );
}

describe('chat middleware (no API call is made in these tests)', () => {
  const cfg: ChatConfig = {
    docsDir: DOCS_DIR,
    model: 'claude-sonnet-5-5',
    budgetUsd: 0,
    origins: ['http://127.0.0.1:5180'],
  };
  const ok = JSON.stringify({
    sessionId: 'abcdefgh-1234',
    messages: [{ role: 'user', content: 'hi' }],
  });

  it('passes other paths on', async () => {
    expect((await call(cfg, { url: '/library/x' })).next).toBe(true);
  });
  it('refuses other origins, so another page cannot spend the budget', async () => {
    const r = await call(cfg, { origin: 'https://example.com', body: ok });
    expect(r.status).toBe(403);
  });
  it('refuses bad bodies and session ids', async () => {
    expect((await call(cfg, { body: 'not json' })).status).toBe(400);
    expect(
      (await call(cfg, { body: JSON.stringify({ sessionId: 'x', messages: [] }) })).status,
    ).toBe(400);
  });
  it('stops at the session budget before calling the API', async () => {
    const r = await call(cfg, { origin: 'http://127.0.0.1:5180', body: ok });
    expect(r.status).toBe(402);
    expect(r.body?.error).toBe('budget');
  });
});

describe.skipIf(!docsAvailable)('systemPrompt', () => {
  it('holds the instructions, the family rules and the fit rule, and is stable', () => {
    const s = systemPrompt(DOCS_DIR);
    expect(s).toContain('You are the Personal Shaper');
    expect(s).toContain('"G-RN"');
    expect(s).toContain('personal-shaper.fit-rule');
    expect(systemPrompt(DOCS_DIR)).toBe(s);
  });
});
