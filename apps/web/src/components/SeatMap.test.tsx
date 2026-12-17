import type { SeatMapResponse } from '@ticketera/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SeatMap } from './SeatMap';

const rows = [...'ABCDEFGH'];
const map: SeatMapResponse = {
  eventId: '1ff8a576-606e-4bc7-a596-2566050de7f5',
  layout: { rows, seatsPerRow: 14, aisleAfter: 7 },
  seats: rows.flatMap((row) =>
    Array.from({ length: 14 }, (_, index) => {
      const number = index + 1;
      const label = `${row}${number}`;
      return { row, number, label, seatId: label, status: 'available' };
    }),
  ),
};

function getSeat(label: string, state = 'disponible') {
  return screen.getByRole('button', { name: `Asiento ${label}, ${state}` });
}

it('organiza los 112 asientos con un pasillo entre las columnas 7 y 8', () => {
  render(<SeatMap map={map} selected={[]} mine={[]} locked={false} onToggle={jest.fn()} />);

  expect(screen.getAllByRole('button')).toHaveLength(112);
  const aisle = getSeat('A7').nextElementSibling;
  expect(aisle).toHaveAttribute('aria-hidden', 'true');
  expect(aisle?.nextElementSibling).toBe(getSeat('A8'));
  expect(screen.getByText('Tu retención')).toBeVisible();
});

it.each([false, true])('mueve un único tabIndex con las flechas con locked=%s', (locked) => {
  render(<SeatMap map={map} selected={[]} mine={[]} locked={locked} onToggle={jest.fn()} />);

  const first = getSeat('A1');
  act(() => first.focus());
  expect(first).toHaveAttribute('tabindex', '0');
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  const next = getSeat('A2');
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute('tabindex', '0');
  expect(screen.getAllByRole('button').filter((seat) => seat.tabIndex === 0)).toEqual([next]);

  act(() => getSeat('A7').focus());
  fireEvent.keyDown(getSeat('A7'), { key: 'ArrowRight' });
  expect(getSeat('A8')).toHaveFocus();
  fireEvent.keyDown(getSeat('A8'), { key: 'ArrowDown' });
  expect(getSeat('B8')).toHaveFocus();
});

it.each([false, true])('emite el identificador solo si locked=%s es falso', (locked) => {
  const onToggle = jest.fn();
  render(<SeatMap map={map} selected={['A2']} mine={['A3']} locked={locked} onToggle={onToggle} />);

  expect(getSeat('A2', 'seleccionado')).toHaveAttribute('aria-pressed', 'true');
  expect(getSeat('A3', 'retenido por ti')).toBeDisabled();
  fireEvent.click(getSeat('A1'));
  expect(onToggle.mock.calls).toEqual(locked ? [] : [['A1']]);
});

it('empieza por el primer asiento disponible y pasa por alto los deshabilitados', () => {
  const mapWithSold: SeatMapResponse = {
    ...map,
    seats: map.seats.map((seat) => ({
      ...seat,
      status: ['A1', 'A3'].includes(seat.seatId) ? 'sold' : seat.status,
    })),
  };
  render(<SeatMap map={mapWithSold} selected={[]} mine={[]} locked={false} onToggle={jest.fn()} />);

  const first = getSeat('A2');
  expect(first).toHaveAttribute('tabindex', '0');
  act(() => first.focus());
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(getSeat('A4')).toHaveFocus();
});
