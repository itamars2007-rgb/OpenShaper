import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { selectSpecs } from '@openshaper/store';
import { finChoices, type Shape } from './brain/shape';
import type { RiderAnswers } from './brain/types';
import { Chat, newChat, type ChatMemory } from './Chat';
import { downloadBoardFile, downloadStl } from './downloads';
import { STRINGS, dirOf, fill, type Lang } from './i18n';
import { fetchFamilies } from './library';
import { Questionnaire } from './Questionnaire';
import { MarkBadge, Result, Specs } from './Result';
import { Session, type SessionState } from './session';
import { boardStore } from './store';
import { Tweaks } from './Tweaks';

const Board3DView = lazy(() =>
  import('@openshaper/render3d').then((m) => ({ default: m.Board3DView })),
);

type Load =
  | { state: 'loading' }
  | { state: 'ready'; session: Session }
  | { state: 'error'; message: string };

type Tab = 'board' | 'chat';

/** A three-quarter view from above the deck, instead of the editor's side view. */
const CAMERA = {
  position: [-120, -150, 130] as [number, number, number],
  target: [0, 0, 0] as [number, number, number],
};

const LANG_KEY = 'personal-shaper.lang';

/** The language picked on an earlier visit; Hebrew the first time. */
function savedLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'he';
  } catch {
    return 'he';
  }
}

const NONE = () => () => {};
const EMPTY: SessionState | null = null;

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
        <path
          d="M2 15c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3"
          stroke="#04131f"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <path
          d="M2 9c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3 2.5 3 5 3"
          stroke="#04131f"
          strokeOpacity=".45"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function InfoIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" />
      <path d="M12 11v6M12 7.5v.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function App() {
  const [lang, setLang] = useState<Lang>(savedLang);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [tab, setTab] = useState<Tab>('board');
  const [busy, setBusy] = useState(false);
  const [chat, setChat] = useState<ChatMemory>(newChat);
  const t = STRINGS[lang];
  const bodyRef = useRef<HTMLDivElement>(null);
  const tweakTimer = useRef<number | undefined>(undefined);
  const board = useSyncExternalStore(boardStore.subscribe, () => boardStore.getState().board);
  const session = load.state === 'ready' ? load.session : null;
  const st = useSyncExternalStore(session?.subscribe ?? NONE, () => session?.get() ?? EMPTY);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirOf(lang);
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Storage may be blocked; the choice then lasts for this visit only.
    }
  }, [lang]);

  useEffect(() => {
    let live = true;
    fetchFamilies()
      .then(
        (families) =>
          live && setLoad({ state: 'ready', session: new Session(boardStore, families) }),
      )
      .catch((e: unknown) => live && setLoad({ state: 'error', message: String(e) }));
    return () => {
      live = false;
    };
  }, []);

  const fit = (a: RiderAnswers) => {
    if (!session) return;
    setBusy(true);
    // Let the button repaint before the (synchronous, ~1 s) fit and checks.
    setTimeout(() => {
      try {
        session.fit(a);
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  // Sliders move freely; the board follows once they rest for a moment.
  const [tweakBusy, setTweakBusy] = useState(false);
  const tweak = (values: Shape) => {
    if (!session) return;
    session.previewTweaks(values);
    window.clearTimeout(tweakTimer.current);
    tweakTimer.current = window.setTimeout(() => {
      setTweakBusy(true);
      window.setTimeout(() => {
        try {
          session.setShape(values);
        } catch {
          // The session put the last accepted rocker back and flagged the error.
        } finally {
          setTweakBusy(false);
        }
      }, 20);
    }, 300);
  };

  const backToQuestions = () => {
    window.clearTimeout(tweakTimer.current);
    session?.reset();
  };

  // A new result (or going back to the questions) starts at the top of the card.
  const base = st?.base ?? null;
  const asking = !st?.outcome;
  useEffect(() => {
    if (tab !== 'board') return;
    bodyRef.current?.scrollTo({ top: 0 });
    if (window.matchMedia('(max-width: 860px)').matches)
      bodyRef.current?.scrollIntoView({ block: 'start' });
  }, [base, asking, tab]);

  const specs = board ? selectSpecs(board) : null;
  const mark = session?.mark ?? null;

  return (
    <div className="page">
      <section className="view" dir="ltr">
        {session && (
          <Suspense fallback={null}>
            <Board3DView store={boardStore} className="canvas" initialCamera={CAMERA} />
          </Suspense>
        )}
        <div className="view-mark" dir={dirOf(lang)} aria-live="polite">
          <MarkBadge t={t} mark={mark} />
        </div>
        <span className="view-hint">{t.dragHint}</span>
      </section>

      <header className="top">
        <div className="brand">
          <BrandMark />
          <div>
            <h1>{t.appName}</h1>
            <p>{t.tagline}</p>
          </div>
        </div>
        <button type="button" className="lang" onClick={() => setLang(lang === 'he' ? 'en' : 'he')}>
          {STRINGS[lang === 'he' ? 'en' : 'he'].langName}
        </button>
      </header>

      <aside className="card">
        {session && (
          <div className="tabs" role="tablist">
            {(['board', 'chat'] as Tab[]).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? 'tab on' : 'tab'}
                onClick={() => setTab(k)}
              >
                {t[`tab_${k}`]}
              </button>
            ))}
          </div>
        )}
        {tab === 'chat' && session ? (
          <Chat t={t} lang={lang} session={session} memory={chat} onMemory={setChat} />
        ) : (
          <div className="card-body" ref={bodyRef}>
            {load.state === 'loading' && <p className="loading">{t.loading}</p>}
            {load.state === 'error' && (
              <p className="bad">
                {t.loadError} ({load.message})
              </p>
            )}
            {st && !st.outcome && (
              <>
                <div className="eyebrow">
                  {t.startEyebrow}
                  <span className="badge">
                    <span className="dot" />
                    {fill(t.familiesBadge, {
                      names: session?.families.map((f) => f.name).join(', ') ?? '',
                    })}
                  </span>
                </div>
                <h2 className="title">{t.qTitle}</h2>
                <Questionnaire
                  key={JSON.stringify(st.answers)}
                  t={t}
                  initial={st.answers}
                  busy={busy}
                  onSubmit={fit}
                />
                {specs && (
                  <>
                    <h3 className="section">{t.template}</h3>
                    <Specs
                      t={t}
                      facts={{
                        lengthCm: specs.length,
                        maxWidthCm: specs.maxWidth,
                        maxThicknessCm: specs.maxThickness,
                        volumeL: specs.volumeLiters,
                      }}
                    />
                  </>
                )}
              </>
            )}
            {st?.outcome && session && (
              <>
                <Result
                  t={t}
                  lang={lang}
                  outcome={st.outcome}
                  familyName={session.family.name}
                  choice={st.choice}
                  names={Object.fromEntries(session.families.map((f) => [f.id, f.name]))}
                  mark={mark}
                >
                  {st.base && st.tweaks && (
                    <Tweaks
                      t={t}
                      lang={lang}
                      ranges={session.ranges}
                      values={st.tweaks}
                      fitted={st.base.tweaks}
                      thicknessCm={
                        st.outcome.status === 'fitted' ? st.outcome.facts.maxThicknessCm : 0
                      }
                      fins={finChoices(session.family.rules)}
                      tail={session.family.tail}
                      familyName={session.family.name}
                      explanations={session.family.explanations}
                      busy={tweakBusy}
                      error={st.tweakError}
                      onChange={tweak}
                      onReset={() => tweak(st.base!.tweaks)}
                    />
                  )}
                </Result>
                {st.outcome.status === 'fitted' && board && (
                  <section className="downloads">
                    <h3 className="section">{t.downloadsTitle}</h3>
                    <div className="dl-row">
                      <button
                        type="button"
                        className="dl"
                        disabled={tweakBusy}
                        onClick={() =>
                          st.outcome?.status === 'fitted' &&
                          downloadBoardFile(board, st.outcome.facts, mark)
                        }
                      >
                        <strong dir="ltr">.board</strong>
                        <span>{t.dl_board}</span>
                      </button>
                      <button
                        type="button"
                        className="dl"
                        disabled={tweakBusy}
                        onClick={() =>
                          st.outcome?.status === 'fitted' &&
                          downloadStl(board, st.outcome.facts, mark)
                        }
                      >
                        <strong>STL</strong>
                        <span>{t.dl_stl}</span>
                      </button>
                    </div>
                    <MarkBadge t={t} mark={mark} full />
                    <p className="muted small">{t.dl_note}</p>
                  </section>
                )}
                <button type="button" className="secondary" onClick={backToQuestions}>
                  {t.again}
                </button>
              </>
            )}
          </div>
        )}
        <div className="card-foot">
          <InfoIcon />
          <span>{t.notForProduction}</span>
        </div>
      </aside>
    </div>
  );
}
