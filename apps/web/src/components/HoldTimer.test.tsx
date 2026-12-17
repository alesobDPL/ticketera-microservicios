import { act, render, screen } from '@testing-library/react';
import { HoldTimer } from './HoldTimer';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('muestra el tiempo del servidor y avisa al minuto y al vencer una sola vez', () => {
  const onExpire = jest.fn();
  const { rerender } = render(<HoldTimer secondsLeft={125} onExpire={onExpire} />);
  expect(screen.getByText('02:05')).toBeVisible();

  act(() => jest.advanceTimersByTime(65_000));
  expect(screen.getByText('01:00')).toBeVisible();
  expect(screen.getByText('Queda 1 minuto').closest('[aria-live="polite"]')).toBeInTheDocument();
  expect(onExpire).not.toHaveBeenCalled();

  act(() => jest.advanceTimersByTime(60_000));
  expect(screen.getByText('Tu reserva venció')).toBeVisible();
  expect(onExpire).toHaveBeenCalledTimes(1);
  rerender(<HoldTimer secondsLeft={0} onExpire={() => onExpire()} />);
  act(() => jest.advanceTimersByTime(10_000));
  expect(onExpire).toHaveBeenCalledTimes(1);
});

it('mantiene el conteo aunque Date.now cambie antes y después del montaje', () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
  render(<HoldTimer secondsLeft={125} onExpire={jest.fn()} />);
  expect(screen.getByText('02:05')).toBeVisible();

  now.mockReturnValue(Date.now() - 7_200_000);
  act(() => jest.advanceTimersByTime(1_000));
  expect(screen.getByText('02:04')).toBeVisible();
});

it('descuenta todo el tiempo monotónico transcurrido entre dos actualizaciones', () => {
  const monotonicNow = jest.spyOn(performance, 'now').mockReturnValue(100);
  render(<HoldTimer secondsLeft={125} onExpire={jest.fn()} />);

  monotonicNow.mockReturnValue(65_100);
  act(() => jest.advanceTimersByTime(1_000));
  expect(screen.getByText('01:00')).toBeVisible();
});

it('avisa una sola vez si se monta con la reserva vencida', () => {
  const onExpire = jest.fn();
  render(<HoldTimer secondsLeft={0} onExpire={onExpire} />, { reactStrictMode: true });
  expect(screen.getByText('Tu reserva venció')).toBeVisible();
  expect(onExpire).toHaveBeenCalledTimes(1);
});
