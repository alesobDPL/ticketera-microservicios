import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { DemoFaultState } from '@ticketera/contracts';
import { DemoActions } from './DemoActions';

const NONE: DemoFaultState = { mode: 'none', secondsLeft: 0 };
const HINT = 'Retén asientos para poder vencerlos';

function setup(props: Partial<ComponentProps<typeof DemoActions>> = {}) {
  const onFault = jest.fn().mockResolvedValue(undefined);
  const onExpire = jest.fn().mockResolvedValue(undefined);
  const all = { fault: NONE, disabled: false, canExpire: true, onFault, onExpire, ...props };
  const view = render(<DemoActions {...all} />);
  return { ...view, all, onFault, onExpire };
}

const button = (name: string) => screen.getByRole('button', { name });
const fail = () => button('Hacer fallar pagos');
const slow = () => button('Lentitud');
const expire = () => button('Vencer reserva ya');

afterEach(() => jest.useRealTimers());

it('muestra los tres botones; solo los de falla son de alternar', () => {
  setup();
  expect(fail()).toHaveAttribute('aria-pressed', 'false');
  expect(slow()).toHaveAttribute('aria-pressed', 'false');
  expect(expire()).not.toHaveAttribute('aria-pressed');
  expect(expire()).toBeEnabled();
  expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  expect(screen.queryByText(/Activa ·/)).not.toBeInTheDocument();
});

it('envía el modo del botón pulsado y vence la reserva', async () => {
  const { onFault, onExpire } = setup();
  await act(async () => { fireEvent.click(fail()); });
  await act(async () => { fireEvent.click(slow()); });
  await act(async () => { fireEvent.click(expire()); });
  expect(onFault.mock.calls).toEqual([['fail'], ['slow']]);
  expect(onExpire).toHaveBeenCalledTimes(1);
});

it.each([
  ['fail', 'Hacer fallar pagos'],
  ['slow', 'Lentitud'],
] as const)('con la falla %s activa, pulsar "%s" envía none', async (mode, name) => {
  const { onFault } = setup({ fault: { mode, secondsLeft: 100 } });
  expect(button(name)).toHaveAttribute('aria-pressed', 'true');
  await act(async () => { fireEvent.click(button(name)); });
  expect(onFault).toHaveBeenCalledWith('none');
});

it('cuenta hacia atrás en local y al llegar a 0 la falla deja de mostrarse activa', async () => {
  jest.useFakeTimers();
  const { onFault } = setup({ fault: { mode: 'fail', secondsLeft: 102 } });
  expect(screen.getByText('Activa · 1:42')).toBeVisible();
  expect(fail()).toHaveAccessibleDescription('Activa · 1:42');
  act(() => { jest.advanceTimersByTime(1_000); });
  expect(screen.getByText('Activa · 1:41')).toBeVisible();
  act(() => { jest.advanceTimersByTime(100_000); });
  expect(screen.getByText('Activa · 0:01')).toBeVisible();
  act(() => { jest.advanceTimersByTime(1_000); });
  expect(screen.queryByText(/Activa ·/)).not.toBeInTheDocument();
  expect(fail()).toHaveAttribute('aria-pressed', 'false');
  await act(async () => { fireEvent.click(fail()); });
  expect(onFault).toHaveBeenCalledWith('fail');
});

it('una falla nueva del servidor reinicia la cuenta', () => {
  jest.useFakeTimers();
  const { rerender, all } = setup({ fault: { mode: 'fail', secondsLeft: 10 } });
  act(() => { jest.advanceTimersByTime(5_000); });
  rerender(<DemoActions {...all} fault={{ mode: 'slow', secondsLeft: 120 }} />);
  expect(screen.getByText('Activa · 2:00')).toBeVisible();
  expect(slow()).toHaveAttribute('aria-pressed', 'true');
  expect(fail()).toHaveAttribute('aria-pressed', 'false');
  rerender(<DemoActions {...all} fault={NONE} />);
  expect(screen.queryByText(/Activa ·/)).not.toBeInTheDocument();
});

it.each([
  ['Hacer fallar pagos', 'onFault'],
  ['Lentitud', 'onFault'],
  ['Vencer reserva ya', 'onExpire'],
] as const)('un doble clic en "%s" manda un solo pedido', async (name, callback) => {
  let resolve: () => void = () => {};
  const action = jest.fn(() => new Promise<void>((done) => { resolve = done; }));
  setup({ [callback]: action });
  act(() => {
    fireEvent.click(button(name));
    fireEvent.click(button(name));
  });
  fireEvent.click(button(name));
  expect(action).toHaveBeenCalledTimes(1);
  expect(button(name)).toHaveAttribute('aria-busy', 'true');
  await act(async () => { resolve(); });
  expect(button(name)).not.toHaveAttribute('aria-busy', 'true');
  fireEvent.click(button(name));
  expect(action).toHaveBeenCalledTimes(2);
  await act(async () => { resolve(); });
});

it('sin reserva que vencer, el botón queda deshabilitado y lo explica', () => {
  const { onExpire } = setup({ canExpire: false });
  expect(expire()).toBeDisabled();
  expect(expire()).toHaveAccessibleDescription(HINT);
  expect(screen.getByText(HINT)).toBeVisible();
  fireEvent.click(expire());
  expect(onExpire).not.toHaveBeenCalled();
  expect(fail()).toBeEnabled();
});

it('deshabilitado, ningún botón manda pedidos', () => {
  const { onFault, onExpire } = setup({ disabled: true });
  for (const element of [fail(), slow(), expire()]) {
    expect(element).toBeDisabled();
    fireEvent.click(element);
  }
  expect(onFault).not.toHaveBeenCalled();
  expect(onExpire).not.toHaveBeenCalled();
});

it('con 429 dice cuántos segundos faltan y permite reintentar', async () => {
  const onFault = jest.fn()
    .mockRejectedValueOnce({ status: 429, error: { code: 'rate_limited', message: 'Demasiadas solicitudes.', retryAfterSeconds: 42 } })
    .mockResolvedValue(undefined);
  setup({ onFault });
  await act(async () => { fireEvent.click(slow()); });
  expect(screen.getByRole('alert')).toHaveTextContent('Demasiados intentos. Prueba de nuevo en 42 s');
  await act(async () => { fireEvent.click(button('Reintentar')); });
  expect(onFault.mock.calls).toEqual([['slow'], ['slow']]);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('con otro error muestra su mensaje', async () => {
  const onExpire = jest.fn().mockRejectedValue({
    status: 409,
    error: { code: 'reservation_not_expirable', message: 'Esta reserva ya no se puede vencer.' },
  });
  setup({ onExpire });
  await act(async () => { fireEvent.click(expire()); });
  expect(screen.getByRole('alert')).toHaveTextContent('Esta reserva ya no se puede vencer.');
});

it('con un fallo sin cuerpo de error muestra un mensaje genérico', async () => {
  setup({ onFault: jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) });
  await act(async () => { fireEvent.click(fail()); });
  expect(screen.getByRole('alert')).toHaveTextContent('No pudimos completar la solicitud. Prueba de nuevo.');
});

it('no ofrece reintentar cuando la acción ya no está disponible', async () => {
  const onExpire = jest.fn().mockRejectedValue(new Error('x'));
  const { rerender, all } = setup({ onExpire });
  await act(async () => { fireEvent.click(expire()); });
  rerender(<DemoActions {...all} canExpire={false} />);
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
});
