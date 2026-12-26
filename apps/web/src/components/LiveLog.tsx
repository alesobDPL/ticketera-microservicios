'use client';

import type { DemoTrace } from '@ticketera/contracts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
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

// Margen para que llegue el scroll de una rueda, una tecla o un clic en la barra, que el navegador anima.
const GESTURE_MS = 500;
const UPWARD_KEYS = ['ArrowUp', 'PageUp', 'Home'];

export function LiveLog({ traces }: { traces: DemoTrace[] }) {
  const [paused, setPaused] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);

  const gesture = useRef({ held: false, until: 0, touchY: 0 });

  function follow(element: HTMLElement) {
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }

  useLayoutEffect(() => {
    if (!paused && viewport.current) follow(viewport.current);
  }, [traces, paused]);

  // Sin trazas nuevas, el log también cambia de tamaño: al mostrarse el panel o al reacomodarse las filas.
  useEffect(() => {
    const element = viewport.current;
    if (paused || !element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => follow(element));
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [paused]);

  // El navegador también mueve el scroll por su cuenta: solo pausa subir con un gesto del usuario.
  function handleScroll() {
    const element = viewport.current;
    if (paused || !element) return;
    const top = element.scrollTop;
    if (element.scrollHeight - element.clientHeight - top > 1) {
      if (!gesture.current.held && performance.now() >= gesture.current.until) return follow(element);
      if (top < lastTop.current) setPaused(true);
    }
    lastTop.current = top;
  }

  function expectUpwardScroll() {
    gesture.current.until = performance.now() + GESTURE_MS;
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (UPWARD_KEYS.includes(event.key) || (event.key === ' ' && event.shiftKey)) expectUpwardScroll();
  }

  // El toque se sigue con sus propios eventos: al desplazar, el navegador cancela los de puntero.
  function handlePointerDown(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    // La barra de desplazamiento no es un hijo: sus eventos llegan del propio contenedor.
    if (event.target === event.currentTarget) expectUpwardScroll();
    gesture.current.held = true;
    const release = () => {
      gesture.current.held = false;
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
  }

  function togglePause() {
    gesture.current.until = 0;
    setPaused((value) => !value);
  }

  return (
    <div className={styles.livelog}>
      <div className={styles.header}>
        <h3 className={styles.title}>Log en vivo</h3>
        <button type="button" className={styles.toggle} onClick={togglePause}>
          {paused ? 'Reanudar' : 'Pausar'}
        </button>
      </div>
      <div ref={viewport} className={styles.viewport} role="log" aria-live="off" aria-label="Log en vivo"
        data-following={paused ? undefined : true}
        tabIndex={0} onScroll={handleScroll} onKeyDown={handleKeyDown} onPointerDown={handlePointerDown}
        onWheel={(event) => { if (event.deltaY < 0 && !event.ctrlKey) expectUpwardScroll(); }}
        onTouchStart={(event) => { gesture.current.touchY = event.touches[0]?.clientY ?? 0; }}
        // El dedo que baja sube el contenido.
        onTouchMove={(event) => {
          if ((event.touches[0]?.clientY ?? 0) > gesture.current.touchY) expectUpwardScroll();
        }}>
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
