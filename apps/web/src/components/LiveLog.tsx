'use client';

import type { DemoTrace } from '@ticketera/contracts';
import { useLayoutEffect, useRef, useState } from 'react';
import { TRACE_STATUS_LABELS } from './SagaPipeline';
import { serviceLabel } from './ServiceHealthRow';
import styles from './LiveLog.module.css';

const clock = new Intl.DateTimeFormat('es-CL', {
  timeZone: 'America/Santiago',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function LiveLog({ traces }: { traces: DemoTrace[] }) {
  const [paused, setPaused] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (paused || !element) return;
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, [traces, paused]);

  // Solo pausa un movimiento hacia arriba: el que hace el propio autoscroll siempre llega al final.
  function handleScroll() {
    const element = viewport.current;
    if (!element) return;
    const top = element.scrollTop;
    if (top < lastTop.current && element.scrollHeight - element.clientHeight - top > 1) setPaused(true);
    lastTop.current = top;
  }

  return (
    <div className={styles.livelog}>
      <div className={styles.header}>
        <h3 className={styles.title}>Log en vivo</h3>
        <button type="button" className={styles.toggle} onClick={() => setPaused((value) => !value)}>
          {paused ? 'Reanudar' : 'Pausar'}
        </button>
      </div>
      <div ref={viewport} className={styles.viewport} role="log" aria-live="off" aria-label="Log en vivo"
        tabIndex={0} onScroll={handleScroll}>
        <ul className={styles.entries}>
          {traces.map((trace) => (
            <li key={trace.id} className={styles.entry} data-status={trace.status}>
              <time dateTime={trace.occurredAt}>{clock.format(new Date(trace.occurredAt))}</time>
              <span>{serviceLabel(trace.service)}</span>
              <span className={styles.status}>{TRACE_STATUS_LABELS[trace.status]}</span>
              <span className={styles.correlation}>{trace.correlationId.slice(0, 8)}</span>
              <span className={styles.detail}>{trace.detail}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
