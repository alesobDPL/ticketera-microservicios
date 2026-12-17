'use client';

import type { SeatMapResponse } from '@ticketera/contracts';
import { Fragment, type KeyboardEvent, useRef, useState } from 'react';
import { isSelectableSeat, Seat, type SeatView } from './Seat';
import { SeatLegend } from './SeatLegend';
import styles from './SeatMap.module.css';

type MapSeat = Omit<SeatMapResponse['seats'][number], 'status'> & { status: SeatView };

type SeatMapProps = {
  map: Omit<SeatMapResponse, 'seats'> & { seats: MapSeat[] };
  selected: string[];
  mine: string[];
  locked: boolean;
  onToggle: (seatId: string) => void;
};

const directions: Partial<Record<string, readonly [number, number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

export function SeatMap({ map, selected, mine, locked, onToggle }: SeatMapProps) {
  const [focusedId, setFocusedId] = useState<string>();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const { rows, seatsPerRow, aisleAfter } = map.layout;
  const selectedIds = new Set(selected);
  const mineIds = new Set(mine);
  const byRow = new Map(rows.map((row) => [row, new Map<number, MapSeat>()] as const));

  for (const seat of map.seats) {
    let view = seat.status;
    if (mineIds.has(seat.seatId)) {
      view = 'mine';
    } else if (view === 'available' && selectedIds.has(seat.seatId)) {
      view = 'selected';
    }
    byRow.get(seat.row)?.set(seat.number, { ...seat, status: view });
  }

  const seatsByPosition = rows.map((row) =>
    Array.from({ length: seatsPerRow }, (_, column) => byRow.get(row)?.get(column + 1)),
  );
  const selectable = seatsByPosition.flat().filter(
    (seat): seat is MapSeat => seat !== undefined && isSelectableSeat(seat.status),
  );
  const tabStop = selectable.find((seat) => seat.seatId === focusedId)
    ?? selectable.find((seat) => seat.status === 'available')
    ?? selectable[0];

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, row: number, column: number) {
    const direction = directions[event.key];
    if (!direction) return;

    event.preventDefault();
    const [rowStep, columnStep] = direction;
    let nextRow = row + rowStep;
    let nextColumn = column + columnStep;

    while (nextRow >= 0 && nextRow < rows.length && nextColumn >= 0 && nextColumn < seatsPerRow) {
      const next = seatsByPosition[nextRow][nextColumn];
      if (next && isSelectableSeat(next.status)) {
        buttons.current.get(next.seatId)?.focus();
        return;
      }
      nextRow += rowStep;
      nextColumn += columnStep;
    }
  }

  return (
    <div className={styles.map}>
      <div className={styles.scroll} role="group" aria-label="Plano de asientos">
        {seatsByPosition.map((seats, rowIndex) => (
          <div className={styles.row} key={rows[rowIndex]}>
            <span className={styles.rowLabel} aria-hidden="true">{rows[rowIndex]}</span>
            {seats.map((seat, column) => (
              <Fragment key={column}>
                {seat ? (
                  <Seat
                    ref={(button) => {
                      if (button) buttons.current.set(seat.seatId, button);
                      else buttons.current.delete(seat.seatId);
                    }}
                    label={seat.label}
                    view={seat.status}
                    disabled={false}
                    aria-disabled={locked || undefined}
                    tabIndex={seat.seatId === tabStop?.seatId ? 0 : -1}
                    onFocus={() => setFocusedId(seat.seatId)}
                    onKeyDown={(event) => moveFocus(event, rowIndex, column)}
                    onToggle={() => onToggle(seat.seatId)}
                  />
                ) : <span className={styles.empty} aria-hidden="true" />}
                {column + 1 === aisleAfter && aisleAfter < seatsPerRow && (
                  <span className={styles.aisle} aria-hidden="true" />
                )}
              </Fragment>
            ))}
          </div>
        ))}
      </div>
      <SeatLegend />
    </div>
  );
}
