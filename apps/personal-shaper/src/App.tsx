import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { selectSpecs } from '@openshaper/store';
import type { BezierBoard } from '@openshaper/kernel';
import { runFit, type FitOutcome } from './brain/run';
import { applyTweaks, tweakRanges, type Tweaks as TweakValues } from './brain/tweak';
import { Tweaks } from './Tweaks';
import type { RiderAnswers } from './brain/types';
import { STRINGS, dirOf, type Lang } from './i18n';
import { fetchGroveler, type Family } from './library';
import { Questionnaire } from './Questionnaire';
import { Result, Specs } from './Result';
import { boardStore } from './store';

const Board3DView = lazy(() =>
  import('@openshaper/render3d').then((m) => ({ default: m.Board3DView })),
);

type Load =
  | { state: 'loading' }
  | { state: 'ready'; family: Family }
  | { state: 'error'; message: string };

const START: RiderAnswers = { weightKg: 75, level: 'advanced', waves: 'small', paddle: 'average' };

/** A three-quarter view from above the deck, instead of the editor's side view. */
const CAMERA = {
  position: [-120, -150, 130] as [number, number, number],
  target: [0, 0, 0] as [number, number, number],
};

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
  const [lang, setLang] = useState<Lang>('he');
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [answers, setAnswers] = useState<RiderAnswers>(START);
  const [outcome, setOutcome] = useState<FitOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  // The fitted board, before any tweak: every tweak starts again from it.
  const [base, setBase] = useState<{
    board: BezierBoard;
    outcome: Extract<FitOutcome, { status: 'fitted' }>;
    values: TweakValues;
  } | null>(null);
  const [tweakValues, setTweakValues] = useState<TweakValues | null>(null);
  const [tweakBusy, setTweakBusy] = useState(false);
  const [tweakError, setTweakError] = useState(false);
  const tweakTimer = useRef<number | undefined>(undefined);
  const t = STRINGS[lang];
  const bodyRef = useRef<HTMLDivElement>(null);
  const board = useSyncExternalStore(boardStore.subscribe, () => boardStore.getState().board);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirOf(lang);
  }, [lang]);

  useEffect(() => {
    let live = true;
    fetchGroveler()
      .then((family) => {
        if (!live) return;
        boardStore.getState().load(family.template);
        setLoad({ state: 'ready', family });
      })
      .catch((e: unknown) => live && setLoad({ state: 'error', message: String(e) }));
    return () => {
      live = false;
    };
  }, []);

  const fit = (a: RiderAnswers) => {
    if (load.state !== 'ready') return;
    setAnswers(a);
    setBusy(true);
    // Let the button repaint before the (synchronous, ~1 s) fit and checks.
    setTimeout(() => {
      try {
        const out = runFit(boardStore, load.family, a);
        setOutcome(out);
        if (out.status === 'fitted') {
          const values = {
            noseRockerCm: out.facts.noseRockerCm,
            tailRockerCm: out.facts.tailRockerCm,
          };
          setBase({ board: boardStore.getState().board!, outcome: out, values });
          setTweakValues(values);
        } else {
          setBase(null);
          setTweakValues(null);
        }
        setTweakError(false);
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  const ranges = load.state === 'ready' ? tweakRanges(load.family.rules) : [];

  // Sliders move freely; the board follows once they rest for a moment.
  const tweak = (values: TweakValues) => {
    if (!base || load.state !== 'ready') return;
    setTweakValues(values);
    window.clearTimeout(tweakTimer.current);
    tweakTimer.current = window.setTimeout(() => {
      setTweakBusy(true);
      window.setTimeout(() => {
        const { plan } = base.outcome;
        try {
          const r = applyTweaks(
            boardStore,
            base.board,
            values,
            ranges,
            load.family.rules,
            { tail: load.family.tail },
            { lengthCm: plan.lengthCm, widthCm: plan.widthCm, volumeL: plan.volumeL },
          );
          setOutcome({ ...base.outcome, ...r });
          setTweakError(false);
        } catch {
          boardStore.getState().load(base.board);
          setOutcome(base.outcome);
          setTweakError(true);
        } finally {
          setTweakBusy(false);
        }
      }, 20);
    }, 300);
  };

  const backToQuestions = () => {
    window.clearTimeout(tweakTimer.current);
    setOutcome(null);
    setBase(null);
    setTweakValues(null);
  };

  // A new result (or going back to the questions) starts at the top of the card.
  const asking = outcome === null;
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
    if (window.matchMedia('(max-width: 860px)').matches)
      bodyRef.current?.scrollIntoView({ block: 'start' });
  }, [base, asking]);

  const specs = board ? selectSpecs(board) : null;

  return (
    <div className="page">
      <section className="view" dir="ltr">
        {load.state === 'ready' && (
          <Suspense fallback={null}>
            <Board3DView store={boardStore} className="canvas" initialCamera={CAMERA} />
          </Suspense>
        )}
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
        <div className="card-body" ref={bodyRef}>
          {load.state === 'loading' && <p className="loading">{t.loading}</p>}
          {load.state === 'error' && (
            <p className="bad">
              {t.loadError} ({load.message})
            </p>
          )}
          {load.state === 'ready' && !outcome && (
            <>
              <div className="eyebrow">
                {t.startEyebrow}
                <span className="badge">
                  <span className="dot" />
                  {t.templateName}
                </span>
              </div>
              <h2 className="title">{t.qTitle}</h2>
              <Questionnaire t={t} initial={answers} busy={busy} onSubmit={fit} />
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
          {outcome && (
            <>
              <Result t={t} lang={lang} outcome={outcome}>
                {base && tweakValues && (
                  <Tweaks
                    t={t}
                    lang={lang}
                    ranges={ranges}
                    values={tweakValues}
                    fitted={base.values}
                    busy={tweakBusy}
                    error={tweakError}
                    onChange={tweak}
                    onReset={() => tweak(base.values)}
                  />
                )}
              </Result>
              <button type="button" className="secondary" onClick={backToQuestions}>
                {t.again}
              </button>
            </>
          )}
        </div>
        <div className="card-foot">
          <InfoIcon />
          <span>{t.notForProduction}</span>
        </div>
      </aside>
    </div>
  );
}
