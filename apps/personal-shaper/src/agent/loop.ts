/**
 * One chat turn with the shaper agent: the dev server forwards each request to
 * the Claude API (it holds the key and the budget); the tools run here, on the
 * rider's session. History is kept whole and sent back unchanged, so thinking
 * and fallback blocks stay valid.
 */
import type {
  BetaContentBlock,
  BetaMessageParam,
  BetaToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ToolOutput } from './tools';

export interface ChatReply {
  content: BetaContentBlock[];
  stop_reason: string | null;
  spentUsd: number;
  budgetUsd: number;
}

export type ChatErrorCode = 'budget' | 'no-key' | 'auth' | 'rate' | 'api' | 'network';

export class ChatError extends Error {
  constructor(
    readonly code: ChatErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type Post = (messages: BetaMessageParam[]) => Promise<ChatReply>;
export type Exec = (name: string, input: unknown) => ToolOutput;

/** Tool rounds allowed in one turn before the agent has to answer. */
export const MAX_ROUNDS = 8;

export interface TurnResult {
  history: BetaMessageParam[];
  text: string;
  /** Tool names the agent called this turn, in order. */
  tools: string[];
  stop: 'done' | 'refusal' | 'max_tokens' | 'rounds';
  spentUsd: number;
  budgetUsd: number;
}

export async function runTurn(
  history: BetaMessageParam[],
  userText: string,
  post: Post,
  exec: Exec,
): Promise<TurnResult> {
  const messages: BetaMessageParam[] = [...history, { role: 'user', content: userText }];
  const tools: string[] = [];
  const texts: string[] = [];
  let spent = { spentUsd: 0, budgetUsd: 0 };
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const reply = await post(messages);
    spent = { spentUsd: reply.spentUsd, budgetUsd: reply.budgetUsd };
    messages.push({ role: 'assistant', content: reply.content });
    for (const b of reply.content) if (b.type === 'text' && b.text.trim()) texts.push(b.text);
    const done = (stop: TurnResult['stop']): TurnResult => ({
      history: messages,
      text: texts.join('\n\n'),
      tools,
      stop,
      ...spent,
    });
    if (reply.stop_reason === 'pause_turn') continue;
    if (reply.stop_reason === 'refusal') return done('refusal');
    if (reply.stop_reason === 'max_tokens') return done('max_tokens');
    if (reply.stop_reason !== 'tool_use') return done('done');
    if (round === MAX_ROUNDS) return done('rounds');
    const results: BetaToolResultBlockParam[] = [];
    for (const b of reply.content) {
      if (b.type !== 'tool_use') continue;
      tools.push(b.name);
      const out = exec(b.name, b.input);
      results.push({
        type: 'tool_result',
        tool_use_id: b.id,
        content: out.content,
        ...(out.isError ? { is_error: true } : {}),
      });
    }
    // All results of one assistant turn go back in a single user message.
    messages.push({ role: 'user', content: results });
  }
  throw new Error('unreachable');
}

/** POSTs to the dev server's /api/chat; errors come back as ChatError codes. */
export function makePost(sessionId: string, lang: 'he' | 'en'): Post {
  return async (messages) => {
    let res: Response;
    try {
      res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, lang, messages }),
      });
    } catch (e) {
      throw new ChatError('network', String(e));
    }
    const body = (await res.json().catch(() => ({}))) as Partial<ChatReply> & {
      error?: ChatErrorCode;
      message?: string;
    };
    if (!res.ok || body.error)
      throw new ChatError(body.error ?? 'api', body.message ?? `HTTP ${res.status}`);
    return body as ChatReply;
  };
}
