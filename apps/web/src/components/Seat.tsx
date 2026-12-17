'use client';

import type { ComponentPropsWithRef } from 'react';
import styles from './Seat.module.css';

export type SeatView = 'available' | 'selected' | 'held' | 'sold' | 'mine';

const labels: Record<SeatView, string> = {
  available: 'disponible',
  selected: 'seleccionado',
  held: 'retenido por otra persona',
  sold: 'vendido',
  mine: 'retenido por ti',
};

const icons: Record<SeatView, string> = {
  available: 'M8 5a3 3 0 1 0 0 6a3 3 0 1 0 0-6Z',
  selected: 'm3 8 3 3 7-7',
  held: 'M8 4v4l2 2 M8 1a7 7 0 1 0 0 14a7 7 0 1 0 0-14Z',
  sold: 'm4 4 8 8 M4 12l8-8',
  mine: 'M5 7V5a3 3 0 0 1 6 0v2 M3 7h10v7H3z M8 10v1',
};

export function isSelectableSeat(view: SeatView) {
  return view === 'available' || view === 'selected';
}

export function SeatMark({ view, label }: { view: SeatView; label?: string }) {
  return (
    <span className={styles.mark} data-view={view} aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={icons[view]} />
      </svg>
      {label && <span>{label}</span>}
    </span>
  );
}

type SeatProps = Pick<
  ComponentPropsWithRef<'button'>,
  'ref' | 'tabIndex' | 'onFocus' | 'onKeyDown' | 'aria-disabled'
> & {
  label: string;
  view: SeatView;
  disabled: boolean;
  onToggle: () => void;
};

export function Seat({ label, view, disabled, onToggle, 'aria-disabled': locked, ...focusProps }: SeatProps) {
  const selectable = isSelectableSeat(view);

  return (
    <button
      {...focusProps}
      type="button"
      className={styles.seat}
      data-view={view}
      aria-label={`Asiento ${label}, ${labels[view]}`}
      aria-pressed={selectable ? view === 'selected' : undefined}
      aria-disabled={locked}
      disabled={disabled || !selectable}
      onClick={locked ? undefined : onToggle}
    >
      <SeatMark view={view} label={label} />
    </button>
  );
}
