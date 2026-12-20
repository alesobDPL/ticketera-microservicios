import { fireEvent, render, screen } from '@testing-library/react';
import { PurchaseSummary } from './PurchaseSummary';

const seats = ['F7', 'F8', 'F9'].map((label) => ({ seatId: label, label }));

it.each([
  ['anonymous', 'Entrar como demo y retener'],
  ['choosing', 'Retener asientos'],
] as const)('muestra el total y la acción principal en modo %s', (mode, action) => {
  const onPrimary = jest.fn();
  render(
    <PurchaseSummary
      seats={seats}
      priceClp={18_000}
      mode={mode}
      busy={false}
      onPrimary={onPrimary}
      onRelease={jest.fn()}
    />,
  );

  for (const { label } of seats) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(screen.getByText('$54.000')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: action }));
  expect(onPrimary).toHaveBeenCalledTimes(1);
});

it('deshabilita la acción sin asientos y muestra un spinner mientras retiene', () => {
  const props = { priceClp: 18_000, onPrimary: jest.fn(), onRelease: jest.fn() };
  const { rerender } = render(<PurchaseSummary {...props} seats={[]} mode="choosing" busy={false} />);
  expect(screen.getByRole('button', { name: 'Retener asientos' })).toBeDisabled();

  rerender(<PurchaseSummary {...props} seats={seats} mode="choosing" busy />);
  const action = screen.getByRole('button', { name: 'Retener asientos' });
  expect(action).toBeDisabled();
  expect(action).toHaveAttribute('aria-busy', 'true');
  expect(action.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
});

it('muestra el temporizador y pagar como acción principal antes de soltar la retención', () => {
  const onRelease = jest.fn();
  const onPrimary = jest.fn();
  render(
    <PurchaseSummary
      seats={seats}
      priceClp={18_000}
      mode="held"
      busy={false}
      onPrimary={onPrimary}
      onRelease={onRelease}
      secondsLeft={125}
      onExpire={jest.fn()}
      notice="Retomaste tu reserva"
      error="Esos asientos ya no están disponibles"
    />,
  );

  expect(screen.getByText('02:05')).toBeVisible();
  expect(screen.getByText('Retomaste tu reserva')).toBeVisible();
  expect(screen.getByText('Esos asientos ya no están disponibles')).toBeVisible();
  const pay = screen.getByRole('button', { name: 'Pagar (simulado) · $54.000' });
  const release = screen.getByRole('button', { name: 'Soltar asientos' });
  expect(screen.getAllByRole('button')).toEqual([pay, release]);
  expect(screen.getByText('Pago de prueba: no se cobra nada real')).toBeVisible();
  fireEvent.click(pay);
  expect(onPrimary).toHaveBeenCalledTimes(1);
  fireEvent.click(release);
  expect(onRelease).toHaveBeenCalledTimes(1);
});

it('al pagar deshabilita los dos botones y muestra el spinner con aria-busy', () => {
  render(
    <PurchaseSummary
      seats={seats}
      priceClp={18_000}
      mode="held"
      busy
      paying
      onPrimary={jest.fn()}
      onRelease={jest.fn()}
      secondsLeft={125}
      onExpire={jest.fn()}
    />,
  );

  const pay = screen.getByRole('button', { name: 'Pagar (simulado) · $54.000' });
  expect(pay).toBeDisabled();
  expect(pay).toHaveAttribute('aria-busy', 'true');
  expect(pay.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Soltar asientos' })).toBeDisabled();
});
