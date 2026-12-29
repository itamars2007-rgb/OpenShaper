import type { ReactNode } from 'react';
import type { Sentence } from './brain/explain';
import { evidenceLabel, type Lang, type StringKey } from './i18n';

type T = Record<StringKey, string>;

/** Sentences, each with how well it is founded. */
export function Notes({ t, lang, notes }: { t: T; lang: Lang; notes: Sentence[] }) {
  return (
    <ul className="says-list">
      {notes.map((n) => (
        <li key={n.en}>
          <span className="txt" dir="auto">
            {n[lang]}
          </span>
          <span className="chip-ev">
            {n.evidence ? evidenceLabel(lang, n.evidence) : t.ev_none}
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface SaysPart {
  key: string;
  title?: string;
  notes: Sentence[];
  /** The direction the rider moved in. */
  active?: boolean;
}

/** "The shaper says": opens under a control. */
export function ShaperSays({
  t,
  lang,
  id,
  open,
  onToggle,
  parts,
  children,
}: {
  t: T;
  lang: Lang;
  id: string;
  open: boolean;
  onToggle: () => void;
  parts: SaysPart[];
  /** Shown first: where the value is against the range. */
  children?: ReactNode;
}) {
  return (
    <div className="says">
      <button
        type="button"
        className="link says-toggle"
        aria-expanded={open}
        aria-controls={`says-${id}`}
        onClick={onToggle}
      >
        {t.saysTitle}
        <span aria-hidden>{open ? ' −' : ' +'}</span>
      </button>
      {open && (
        <div className="says-body" id={`says-${id}`}>
          {children}
          {parts
            .filter((p) => p.notes.length > 0)
            .map((p) => (
              <div key={p.key} className={p.active ? 'says-part on' : 'says-part'}>
                {p.title && <h5 dir="auto">{p.title}</h5>}
                <Notes t={t} lang={lang} notes={p.notes} />
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
