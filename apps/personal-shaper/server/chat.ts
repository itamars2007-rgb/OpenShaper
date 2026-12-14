/**
 * POST /api/chat on the local dev server: forwards the conversation to the
 * Claude API. It holds the credentials (from .env or an `ant auth login`
 * profile; they never reach the browser) and a spending budget per session.
 * The agent's instructions, family rules and fit rule are read from
 * Personal-Shaper, not the repository (Projects/15 §3, §6).
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaMessageParam,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { TOOL_SCHEMAS } from '../src/agent/schemas';

export const CHAT_PATH = '/api/chat';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_BUDGET_USD = 0.5;
const MAX_BODY_BYTES = 2_000_000;
const MAX_SESSIONS = 200;

/** $ per million tokens (input, output, cache read); cache writes are 1.25 x input. */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
};
/** Unknown models are charged at the highest price above, so the budget errs on the safe side. */
const FALLBACK_PRICE = { input: 10, output: 50, cacheRead: 1 };

export function costUsd(model: string, u: BetaUsage): number {
  const p = PRICES[model] ?? FALLBACK_PRICE;
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  return (
    (u.input_tokens * p.input +
      write * p.input * 1.25 +
      read * p.cacheRead +
      u.output_tokens * p.output) /
    1e6
  );
}

/** The agent's instructions and the family data, in a fixed order (a stable, cacheable prefix). */
export function systemPrompt(docsDir: string): string {
  const read = (p: string) => readFileSync(resolve(docsDir, p), 'utf8').trim();
  return [
    read('Agent/shaper-prompt.md'),
    '## Family rules (Board-Library/05-Groveler/groveler.rules.json)',
    read('Board-Library/05-Groveler/groveler.rules.json'),
    '## Fit rule (Board-Library/05-Groveler/groveler.fit.json)',
    read('Board-Library/05-Groveler/groveler.fit.json'),
  ].join('\n\n');
}

export interface ChatConfig {
  docsDir: string;
  apiKey?: string;
  model: string;
  budgetUsd: number;
  /** Origins allowed to call (the app's own); others are refused, so no other page can spend the budget. */
  origins: string[];
}

type Send = (status: number, body: unknown) => void;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        fail(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

export function chatMiddleware(cfg: ChatConfig) {
  const spent = new Map<string, number>();
  let client: Anthropic | null = null;
  const getClient = () => (client ??= new Anthropic(cfg.apiKey ? { apiKey: cfg.apiKey } : {}));

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? '').split('?')[0];
    if (url !== CHAT_PATH) return next();
    const send: Send = (status, body) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return send(405, { error: 'api', message: 'POST only' });
    const origin = req.headers.origin;
    if (origin && !cfg.origins.includes(origin))
      return send(403, { error: 'api', message: 'origin not allowed' });

    let body: { sessionId?: unknown; messages?: unknown };
    try {
      body = JSON.parse(await readBody(req)) as typeof body;
    } catch {
      return send(400, { error: 'api', message: 'bad request body' });
    }
    const sessionId = body.sessionId;
    if (typeof sessionId !== 'string' || !/^[\w-]{8,64}$/.test(sessionId))
      return send(400, { error: 'api', message: 'bad sessionId' });
    if (!Array.isArray(body.messages) || body.messages.length === 0)
      return send(400, { error: 'api', message: 'messages required' });

    const used = spent.get(sessionId) ?? 0;
    if (used >= cfg.budgetUsd)
      return send(402, { error: 'budget', spentUsd: used, budgetUsd: cfg.budgetUsd });

    let system: string;
    try {
      system = systemPrompt(cfg.docsDir);
    } catch (e) {
      return send(500, { error: 'api', message: `cannot read the agent files: ${String(e)}` });
    }

    try {
      const response = await getClient().beta.messages.create({
        model: cfg.model,
        max_tokens: 16000,
        system,
        tools: TOOL_SCHEMAS,
        messages: body.messages as BetaMessageParam[],
        cache_control: { type: 'ephemeral' },
        output_config: { effort: 'medium' },
        // On a policy decline the API re-runs the request on a fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      if (spent.size >= MAX_SESSIONS && !spent.has(sessionId)) {
        const oldest = spent.keys().next().value;
        if (oldest !== undefined) spent.delete(oldest);
      }
      const total = used + costUsd(response.model, response.usage);
      spent.set(sessionId, total);
      return send(200, {
        content: response.content,
        stop_reason: response.stop_reason,
        spentUsd: total,
        budgetUsd: cfg.budgetUsd,
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError)
        return send(401, { error: 'auth', message: 'the API key was not accepted' });
      if (e instanceof Anthropic.RateLimitError)
        return send(429, { error: 'rate', message: 'rate limited; try again shortly' });
      if (e instanceof Anthropic.APIError)
        return send(502, { error: 'api', message: `${e.status ?? ''} ${e.message}` });
      // No key and no `ant auth login` profile: the SDK cannot authenticate.
      if (e instanceof Anthropic.AnthropicError)
        return send(503, { error: 'no-key', message: e.message });
      return send(500, { error: 'api', message: String(e) });
    }
  };
}
