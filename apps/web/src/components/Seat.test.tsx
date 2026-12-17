import { fireEvent, render, screen } from '@testing-library/react';
import { Seat } from './Seat';

it.each([
  ['available', 'disponible', false],
  ['selected', 'seleccionado', false],
  ['held', 'retenido por otra persona', true],
  ['sold', 'vendido', true],
  ['mine', 'retenido por ti', true],
] as const)('muestra el estado %s del asiento', (view, state, disabled) => {
  const onToggle = jest.fn();
  render(<Seat label="F7" view={view} disabled={false} onToggle={onToggle} />);

  const seat = screen.getByRole('button', { name: `Asiento F7, ${state}` });
  expect(seat).toHaveAttribute('data-view', view);
  expect(seat.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  if (disabled) {
    expect(seat).toBeDisabled();
  } else {
    expect(seat).toHaveAttribute('aria-pressed', String(view === 'selected'));
  }

  fireEvent.click(seat);
  expect(onToggle).toHaveBeenCalledTimes(disabled ? 0 : 1);
});

it('permite deshabilitar un asiento disponible por props', () => {
  const onToggle = jest.fn();
  render(<Seat label="F7" view="available" disabled onToggle={onToggle} />);

  const seat = screen.getByRole('button', { name: 'Asiento F7, disponible' });
  expect(seat).toBeDisabled();
  fireEvent.click(seat);
  expect(onToggle).not.toHaveBeenCalled();
});
