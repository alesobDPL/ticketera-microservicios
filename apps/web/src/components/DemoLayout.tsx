'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { DemoConsole } from './DemoConsole';
import { useDemoMode } from './DemoModeProvider';
import styles from './DemoLayout.module.css';

/** Columna desde 1280 px, panel inferior de 768 a 1279 px y hoja modal bajo 768 px. */
type Layout = 'wide' | 'panel' | 'sheet';

const WIDE_QUERY = '(width >= 1280px)';
const SHEET_QUERY = '(width < 768px)';

function readLayout(): Layout {
  if (typeof window.matchMedia !== 'function') return 'wide';
  if (window.matchMedia(WIDE_QUERY).matches) return 'wide';
  return window.matchMedia(SHEET_QUERY).matches ? 'sheet' : 'panel';
}

function subscribeLayout(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const queries = [WIDE_QUERY, SHEET_QUERY].map((query) => window.matchMedia(query));
  queries.forEach((query) => query.addEventListener('change', onChange));
  return () => queries.forEach((query) => query.removeEventListener('change', onChange));
}

// En el servidor el modo demo siempre está apagado, así que este valor no llega a pintarse.
function serverLayout(): Layout {
  return 'wide';
}

/**
 * La consola cuelga siempre del mismo `<dialog>`, para que no se desmonte (ni pierda la cuenta atrás)
 * al plegarla, cerrarla o cambiar el ancho. Solo bajo 768 px se usa como diálogo modal.
 */
function DemoDock({ layout }: { layout: Layout }) {
  const [expanded, setExpanded] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const panelId = `${id}-panel`;
  const titleId = `${id}-title`;
  const sheet = layout === 'sheet';
  const visible = layout === 'wide' || expanded;

  // `open` se maneja aquí y no en el JSX: React no sabría que `close()` lo quitó.
  useEffect(() => {
    const element = dialog.current;
    if (!element || !visible) return;
    // `show()` movería el foco a la consola, así que en columna y panel solo se pone el atributo.
    if (sheet) element.showModal();
    else element.open = true;
    return () => element.close();
  }, [sheet, visible]);

  return (
    <div className={styles.dock}>
      {layout !== 'wide' && (
        <button type="button" className={styles.toggle} aria-controls={panelId}
          aria-expanded={sheet ? undefined : expanded} aria-haspopup={sheet ? 'dialog' : undefined}
          onClick={() => setExpanded(sheet || !expanded)}>
          Detrás de escena
          <svg className={styles.chevron} viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 15 6-6 6 6" />
          </svg>
        </button>
      )}
      <dialog ref={dialog} id={panelId} className={styles.panel}
        role={sheet ? undefined : 'none'} aria-labelledby={sheet ? titleId : undefined}
        // "close" llega tarde: se ignora si la hoja volvió a abrirse o dejó de ser hoja.
        onClose={() => { if (sheet && !dialog.current?.open) setExpanded(false); }}>
        <div className={styles.head}>
          <h2 id={titleId} className={styles.title}>Detrás de escena</h2>
          {sheet && (
            <button type="button" className={styles.dismiss} onClick={() => setExpanded(false)}>Cerrar</button>
          )}
        </div>
        <DemoConsole />
      </dialog>
    </div>
  );
}

export function DemoLayout({ children }: { children: ReactNode }) {
  const { active } = useDemoMode();
  const layout = useSyncExternalStore(subscribeLayout, readLayout, serverLayout);
  // Las claves permiten poner la barra de la hoja antes de la página sin desmontar ninguna de las dos.
  const page = <div key="page" className={styles.buyer}>{children}</div>;
  const dock = active && <DemoDock key="dock" layout={layout} />;

  return (
    <div className={styles.layout} data-layout={active ? layout : undefined}>
      {layout === 'sheet' ? [dock, page] : [page, dock]}
    </div>
  );
}
