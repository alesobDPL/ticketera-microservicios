import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { DemoState, DemoTrace, Reservation } from '@ticketera/contracts';
import { DemoConsole } from './DemoConsole';
import { useDemoMode } from './DemoModeProvider';

jest.mock('./DemoModeProvider', () => ({ useDemoMode: jest.fn() }));

const NO_SESSION = 'Entra como demo para conectar la consola';
const NO_TRACES = 'Haz una compra para ver la saga';
const DISCONNECTED = 'Consola desconectada, reintentando';

const state: DemoState = {
  services: [
    { service: 'pagos', instanceId: 'aaaaaa111111', health: 'up', breaker: 'open', queueDepth: null },
    { service: 'pagos', instanceId: 'bbbbbb222222', health: 'up', breaker: 'closed', queueDepth: null },
  ],
  rabbitmq: { health: 'up', queueDepth: 2 },
};

const trace: DemoTrace = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'trace',
  correlationId: '295f1909-ca74-465d-8b8a-46652df88164',
  userId: '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e',
  service: 'reservas',
  step: 'reservas',
  status: 'ok',
  detail: 'Asientos retenidos',
  occurredAt: '2027-01-01T15:04:05Z',
};

const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164',
  eventId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  status: 'HELD',
  seats: [{ seatId: 'F7', label: 'F7' }],
  totalClp: 12000,
  expiresAt: '2027-01-01T00:02:00Z',
  secondsLeft: 120,
  statusReason: null,
  paymentRejectionReason: null,
  refundStatus: null,
  confirmedAt: null,
};

type DemoValue = ReturnType<typeof useDemoMode>;

const setFault = jest.fn();
const expireActive = jest.fn();

function demo(overrides: Partial<DemoValue> = {}) {
  jest.mocked(useDemoMode).mockReturnValue({
    active: true,
    setActive: () => {},
    hasSession: true,
    connection: 'open',
    state,
    traces: [trace],
    fault: { mode: 'none', secondsLeft: 0 },
    setFault,
    activeReservation: reservation,
    setActiveReservation: () => {},
    expireActive,
    ...overrides,
  });
}

const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  setFault.mockReset().mockResolvedValue(undefined);
  expireActive.mockReset().mockResolvedValue(undefined);
});

it('con datos muestra saga, servicios, circuitos, log y acciones', () => {
  demo();
  render(<DemoConsole />);
  expect(screen.getByRole('list', { name: 'Saga' })).toBeVisible();
  expect(screen.getByRole('list', { name: 'Servicios' })).toBeVisible();
  expect(screen.getByText('2 en cola')).toBeVisible();
  expect(screen.getByText('Circuito abierto')).toBeVisible();
  expect(screen.getByText('Circuito cerrado')).toBeVisible();
  expect(within(screen.getByRole('log')).getByText('Asientos retenidos')).toBeVisible();
  expect(button('Hacer fallar pagos')).toBeEnabled();
  expect(button('Vencer reserva ya')).toBeEnabled();
  expect(screen.queryByText(NO_SESSION)).not.toBeInTheDocument();
  expect(screen.queryByText(NO_TRACES)).not.toBeInTheDocument();
  expect(screen.queryByText('Conectando')).not.toBeInTheDocument();
  expect(screen.queryByText(DISCONNECTED)).not.toBeInTheDocument();
});

it('sin sesión pide entrar y deja los botones deshabilitados', () => {
  demo({ hasSession: false, connection: 'idle', state: null, traces: [], activeReservation: null });
  render(<DemoConsole />);
  expect(screen.getByText(NO_SESSION)).toBeVisible();
  for (const name of ['Hacer fallar pagos', 'Lentitud', 'Vencer reserva ya']) expect(button(name)).toBeDisabled();
  expect(screen.queryByText(NO_TRACES)).not.toBeInTheDocument();
  expect(screen.queryByRole('log')).not.toBeInTheDocument();
});

it('sin trazas invita a comprar', () => {
  demo({ traces: [] });
  render(<DemoConsole />);
  expect(screen.getByText(NO_TRACES)).toBeVisible();
  expect(screen.queryByRole('list', { name: 'Saga' })).not.toBeInTheDocument();
  expect(screen.getByRole('list', { name: 'Servicios' })).toBeVisible();
});

it('conectando lo dice', () => {
  demo({ connection: 'connecting', state: null, traces: [] });
  render(<DemoConsole />);
  expect(screen.getByRole('status')).toHaveTextContent('Conectando');
  expect(screen.queryByText(NO_TRACES)).not.toBeInTheDocument();
});

it('desconectada avisa y conserva los datos', () => {
  demo({ connection: 'disconnected' });
  render(<DemoConsole />);
  expect(screen.getByRole('status')).toHaveTextContent(DISCONNECTED);
  expect(screen.getByRole('list', { name: 'Saga' })).toBeVisible();
  expect(screen.getByRole('list', { name: 'Servicios' })).toBeVisible();
  expect(screen.getByRole('log')).toBeVisible();
});

it.each(['HELD', 'PAYMENT_PENDING'] as const)('permite vencer una reserva en %s', async (status) => {
  demo({ activeReservation: { ...reservation, status } });
  render(<DemoConsole />);
  await act(async () => { fireEvent.click(button('Vencer reserva ya')); });
  expect(expireActive).toHaveBeenCalledTimes(1);
});

it.each(['CONFIRMED', 'CANCELLED', 'EXPIRED', 'DEMO_EXPIRED', null] as const)(
  'no permite vencer con la reserva en %s',
  (status) => {
    demo({ activeReservation: status ? { ...reservation, status } : null });
    render(<DemoConsole />);
    expect(button('Vencer reserva ya')).toBeDisabled();
    expect(screen.getByText('Retén asientos para poder vencerlos')).toBeVisible();
  },
);

it('un doble clic manda un solo pedido', () => {
  setFault.mockReturnValue(new Promise(() => {}));
  demo();
  render(<DemoConsole />);
  fireEvent.click(button('Hacer fallar pagos'));
  fireEvent.click(button('Hacer fallar pagos'));
  expect(setFault).toHaveBeenCalledTimes(1);
  expect(setFault).toHaveBeenCalledWith('fail');
});
