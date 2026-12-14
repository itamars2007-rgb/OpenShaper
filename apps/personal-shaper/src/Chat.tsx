import { useEffect, useRef, useState } from 'react';
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { ChatError, makePost, runTurn, type TurnResult } from './agent/loop';
import { executeTool } from './agent/tools';
import { fill, type Lang, type StringKey } from './i18n';
import type { Session } from './session';

type T = Record<StringKey, string>;

interface Line {
  who: 'rider' | 'shaper' | 'note';
  text: string;
  tools?: string[];
  error?: boolean;
}

const SUGGESTIONS: StringKey[] = ['sg_start', 'sg_why', 'sg_wider', 'sg_rocker'];

const STOP_NOTE: Partial<Record<TurnResult['stop'], StringKey>> = {
  refusal: 'err_refusal',
  max_tokens: 'err_cut',
  rounds: 'err_rounds',
};

/** The chat: kept by App while the rider switches tabs. */
export interface ChatMemory {
  sessionId: string;
  history: BetaMessageParam[];
  lines: Line[];
  spent: { spentUsd: number; budgetUsd: number } | null;
}

export const newChat = (): ChatMemory => ({
  sessionId: crypto.randomUUID(),
  history: [],
  lines: [],
  spent: null,
});

export function Chat({
  t,
  lang,
  session,
  memory,
  onMemory,
}: {
  t: T;
  lang: Lang;
  session: Session;
  memory: ChatMemory;
  onMemory: (m: ChatMemory) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [memory.lines.length, busy]);

  const send = async (said: string) => {
    const msg = said.trim();
    if (!msg || busy) return;
    setText('');
    setBusy(true);
    let lines: Line[] = [...memory.lines, { who: 'rider', text: msg }];
    onMemory({ ...memory, lines });
    try {
      const r = await runTurn(
        memory.history,
        msg,
        makePost(memory.sessionId, lang),
        (name, input) => executeTool(session, name, input),
      );
      if (r.text) lines = [...lines, { who: 'shaper', text: r.text, tools: r.tools }];
      const note = STOP_NOTE[r.stop];
      if (note) lines = [...lines, { who: 'note', text: t[note], error: true }];
      onMemory({
        ...memory,
        history: r.history,
        lines,
        spent: { spentUsd: r.spentUsd, budgetUsd: r.budgetUsd },
      });
    } catch (e) {
      const code = e instanceof ChatError ? e.code : 'api';
      const key: StringKey = code === 'no-key' ? 'err_nokey' : (`err_${code}` as StringKey);
      const detail = code === 'api' ? ` ${(e as Error).message}` : '';
      // The turn did not finish: the history stays as it was, so the rider can try again.
      onMemory({
        ...memory,
        lines: [...lines, { who: 'note', text: t[key] + detail, error: true }],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      <div className="chat-lines" aria-live="polite">
        {memory.lines.length === 0 && (
          <>
            <p className="muted small">{t.chatIntro}</p>
            <div className="suggest">
              {SUGGESTIONS.map((k) => (
                <button key={k} type="button" className="chip" onClick={() => void send(t[k])}>
                  {t[k]}
                </button>
              ))}
            </div>
          </>
        )}
        {memory.lines.map((l, i) => (
          <div key={i} className={`bubble ${l.who}${l.error ? ' error' : ''}`}>
            {l.tools && l.tools.length > 0 && (
              <div className="tools-used">
                {[...new Set(l.tools)].map((name) => (
                  <span key={name} className="chip-ev">
                    {t[`tool_${name}` as StringKey] ?? name}
                  </span>
                ))}
              </div>
            )}
            <div className="bubble-text">{l.text}</div>
          </div>
        ))}
        {busy && <div className="bubble shaper typing">{t.thinking}</div>}
        <div ref={endRef} />
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          value={text}
          rows={2}
          placeholder={t.chatPlaceholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <button type="submit" className="primary send" disabled={busy || !text.trim()}>
          {t.send}
        </button>
      </form>
      {memory.spent && (
        <p className="muted small budget">
          {fill(t.budgetUsed, {
            spent: memory.spent.spentUsd.toFixed(3),
            budget: memory.spent.budgetUsd.toFixed(2),
          })}
        </p>
      )}
    </div>
  );
}
