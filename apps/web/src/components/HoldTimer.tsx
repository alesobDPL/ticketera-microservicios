'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './HoldTimer.module.css';

export function HoldTimer({ secondsLeft, onExpire }: { secondsLeft: number; onExpire: () => void }) {
  const [remaining, setRemaining] = useState(secondsLeft);
  const initialSeconds = useRef(secondsLeft);
  const expire = useRef(onExpire);
  const expired = useRef(false);

  useEffect(() => {
    expire.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    const deadline = performance.now() + initialSeconds.current * 1_000;
    let timeout: number | undefined;

    function tick() {
      const milliseconds = deadline - performance.now();
      const seconds = Math.max(0, Math.ceil(milliseconds / 1_000));
      setRemaining(seconds);

      if (seconds > 0) {
        const nextSecond = milliseconds - (seconds - 1) * 1_000;
        timeout = window.setTimeout(tick, Math.ceil(nextSecond));
      } else if (!expired.current) {
        expired.current = true;
        expire.current();
      }
    }

    tick();
    return () => window.clearTimeout(timeout);
  }, []);

  const minutes = String(Math.floor(remaining / 60)).padStart(2, '0');
  const seconds = String(remaining % 60).padStart(2, '0');

  return (
    <div className={styles.timer}>
      <span className={styles.clock} role="timer" aria-label="Tiempo restante">
        {minutes}:{seconds}
      </span>
      <span className={styles.notice} aria-live="polite">
        {remaining === 0 ? 'Tu reserva venció' : remaining <= 60 ? 'Queda 1 minuto' : null}
      </span>
    </div>
  );
}
