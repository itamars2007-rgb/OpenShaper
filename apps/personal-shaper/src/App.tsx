import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { selectSpecs } from '@openshaper/store';
import { runFit, type FitOutcome } from './brain/run';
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

export function App() {
  const [lang, setLang] = useState<Lang>('he');
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [answers, setAnswers] = useState<RiderAnswers>(START);
  const [outcome, setOutcome] = useState<FitOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const t = STRINGS[lang];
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
        setOutcome(runFit(boardStore, load.family, a));
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  const specs = board ? selectSpecs(board) : null;

  return (
    <div className="page">
      <header className="top">
        <div>
          <h1>{t.appName}</h1>
          <p className="tagline">{t.tagline}</p>
        </div>
        <button type="button" className="lang" onClick={() => setLang(lang === 'he' ? 'en' : 'he')}>
          {STRINGS[lang === 'he' ? 'en' : 'he'].langName}
        </button>
      </header>

      <main className="body">
        <section className="panel">
          {load.state === 'loading' && <p>{t.loading}</p>}
          {load.state === 'error' && (
            <p className="bad">
              {t.loadError} ({load.message})
            </p>
          )}
          {load.state === 'ready' && !outcome && (
            <>
              <p className="muted">
                {t.template}: {t.templateName}
              </p>
              {specs && (
                <Specs
                  t={t}
                  facts={{
                    lengthCm: specs.length,
                    maxWidthCm: specs.maxWidth,
                    maxThicknessCm: specs.maxThickness,
                    volumeL: specs.volumeLiters,
                  }}
                />
              )}
              <Questionnaire t={t} initial={answers} busy={busy} onSubmit={fit} />
            </>
          )}
          {outcome && (
            <>
              <Result t={t} lang={lang} outcome={outcome} />
              <button type="button" className="secondary" onClick={() => setOutcome(null)}>
                {t.again}
              </button>
            </>
          )}
          <p className="warn">{t.notForProduction}</p>
        </section>

        <section className="view" dir="ltr">
          {load.state === 'ready' && (
            <Suspense fallback={<p className="center">{t.loading}</p>}>
              <Board3DView store={boardStore} className="canvas" />
            </Suspense>
          )}
        </section>
      </main>
    </div>
  );
}
