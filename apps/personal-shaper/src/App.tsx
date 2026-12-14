import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { selectSpecs } from '@openshaper/store';
import { STRINGS, dirOf, type Lang } from './i18n';
import { feetText, inchesText } from './format';
import { fetchTemplate, GROVELER_BOARD } from './library';
import { boardStore } from './store';

const Board3DView = lazy(() =>
  import('@openshaper/render3d').then((m) => ({ default: m.Board3DView })),
);

type Load = { state: 'loading' } | { state: 'ready' } | { state: 'error'; message: string };

export function App() {
  const [lang, setLang] = useState<Lang>('he');
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const t = STRINGS[lang];
  const board = useSyncExternalStore(boardStore.subscribe, () => boardStore.getState().board);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirOf(lang);
  }, [lang]);

  useEffect(() => {
    let live = true;
    fetchTemplate(GROVELER_BOARD)
      .then((b) => {
        if (!live) return;
        boardStore.getState().load(b);
        setLoad({ state: 'ready' });
      })
      .catch((e: unknown) => live && setLoad({ state: 'error', message: String(e) }));
    return () => {
      live = false;
    };
  }, []);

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
          <h2>
            {t.template}: {t.templateName}
          </h2>
          {load.state === 'loading' && <p>{t.loading}</p>}
          {load.state === 'error' && (
            <p className="error">
              {t.loadError} ({load.message})
            </p>
          )}
          {specs && (
            <dl className="specs">
              <dt>{t.length}</dt>
              <dd dir="ltr">
                {specs.length.toFixed(1)} cm ({feetText(specs.length)})
              </dd>
              <dt>{t.width}</dt>
              <dd dir="ltr">
                {specs.maxWidth.toFixed(1)} cm ({inchesText(specs.maxWidth)})
              </dd>
              <dt>{t.thickness}</dt>
              <dd dir="ltr">
                {specs.maxThickness.toFixed(2)} cm ({inchesText(specs.maxThickness)})
              </dd>
              <dt>{t.volume}</dt>
              <dd>
                {specs.volumeLiters.toFixed(1)} {t.liters}
              </dd>
            </dl>
          )}
          <p className="next">{t.nextStep}</p>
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
