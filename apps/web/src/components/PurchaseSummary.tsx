'use client';

import type { Reservation } from '@ticketera/contracts';
import { formatClp } from '../lib/format';
import { HoldTimer } from './HoldTimer';
import styles from './PurchaseSummary.module.css';

type PurchaseSummaryProps = {
  seats: Reservation['seats'];
  priceClp: number;
  busy: boolean;
  onPrimary: () => void;
  onRelease: () => void;
  notice?: string;
  error?: string;
} & (
  | { mode: 'anonymous' | 'choosing'; secondsLeft?: number; onExpire?: () => void }
  | { mode: 'held'; secondsLeft: number; onExpire: () => void }
);

export function PurchaseSummary(props: PurchaseSummaryProps) {
  const { seats, priceClp, mode, busy, onPrimary, onRelease, notice, error } = props;

  return (
    <section className={styles.summary} aria-label="Resumen de compra">
      <div className={styles.details}>
        <span>{seats.length} {seats.length === 1 ? 'asiento' : 'asientos'}</span>
        <strong>{formatClp(priceClp * seats.length)}</strong>
      </div>
      {seats.length > 0 && (
        <ul className={styles.seats} aria-label="Asientos">
          {seats.map(({ seatId, label }) => <li key={seatId}>{label}</li>)}
        </ul>
      )}
      <p className={styles.notice} aria-live="polite">{notice}</p>
      <p className={styles.error} aria-live="polite">{error}</p>
      {props.mode === 'held' ? (
        <>
          <HoldTimer secondsLeft={props.secondsLeft} onExpire={props.onExpire} />
          <button type="button" className={styles.release} onClick={onRelease} disabled={busy}>
            Soltar asientos
          </button>
        </>
      ) : (
        <button
          type="button"
          className={styles.primary}
          onClick={onPrimary}
          disabled={seats.length === 0 || busy}
          aria-busy={busy || undefined}
        >
          {busy && <span className={styles.spinner} aria-hidden="true" />}
          {mode === 'anonymous' ? 'Entrar como demo y retener' : 'Retener asientos'}
        </button>
      )}
    </section>
  );
}
