import type { Reservation } from '@ticketera/contracts';
import { act, render, screen } from '@testing-library/react';
import { seedEvents } from '../lib/events.fixture';
import { formatClp, formatEventDate } from '../lib/format';
import { PaymentPage } from './PaymentPage';

const event = seedEvents[0];
const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164', eventId: event.id, status: 'PAYMENT_PENDING',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: event.priceClp * 2, expiresAt: '2027-01-01T00:02:00Z', secondsLeft: 120,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
  refundStatus: null,
};
const reservationUrl = `/api/reservations/${reservation.id}`;
const eventUrl = `/api/events/${event.id}`;
const ticketsUrl = `/api/tickets?reservationId=${reservation.id}`;
const emailUrl = `/api/reservations/${reservation.id}/email`;
const request = jest.fn();
const mockPush = jest.fn();
const originalFetch = globalThis.fetch;
let hidden: jest.SpyInstance;

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

function response(status: number, body?: unknown) {
  return { status, ok: status < 300, json: async () => body };
}

function setup(initial: Reservation | null = reservation) {
  let current = initial;
  const read = jest.fn(() => current ? response(200, { reservation: current }) : response(404));
  request.mockImplementation(async (url: string) => {
    if (url === reservationUrl) return read();
    if (url === eventUrl) return response(200, { event });
    if (url === ticketsUrl) return response(200, { tickets: [] });
    if (url === emailUrl) return response(404);
    throw new Error(`Ruta inesperada ${url}`);
  });
  const view = render(<PaymentPage reservationId={reservation.id} />);
  return { ...view, read, update: (value: Reservation | null) => { current = value; } };
}

async function ready() {
  await act(async () => {});
}

async function advance(milliseconds: number) {
  await act(() => jest.advanceTimersByTimeAsync(milliseconds));
}

beforeEach(() => {
  jest.useFakeTimers();
  hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  request.mockReset();
  mockPush.mockReset();
  globalThis.fetch = request;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

it('carga inmediatamente, muestra el evento y el resumen, sondea cada segundo y para al aprobar', async () => {
  const { read, update } = setup();
  expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'true');
  await ready();
  expect(screen.getByRole('heading', { name: event.name })).toBeVisible();
  expect(screen.getByText(formatEventDate(event.startsAt))).toBeVisible();
  const summary = screen.getByRole('region', { name: 'Resumen de compra' });
  expect(summary).toHaveTextContent('F7, F8');
  expect(summary).toHaveTextContent(formatClp(reservation.totalClp));
  expect(read).toHaveBeenCalledTimes(1);
  await advance(999);
  expect(read).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(read).toHaveBeenCalledTimes(2);
  update({ ...reservation, status: 'CONFIRMED', statusReason: 'confirmed' });
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();
  expect(screen.getByText('Emitiendo entradas')).toBeVisible();
  expect(screen.getByText('295f1909', { exact: true })).toBeVisible();
  await advance(5000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.filter(([url]) => url === eventUrl)).toHaveLength(1);
});

it('avisa exactamente a los diez segundos si sigue procesando', async () => {
  setup();
  await ready();
  await advance(9999);
  const notice = 'Está tardando más de lo normal. Seguimos intentando.';
  expect(screen.queryByText(notice)).not.toBeInTheDocument();
  await advance(1);
  expect(screen.getByText(notice)).toBeVisible();
});

it.each([
  ['CANCELLED', 'payment_rejected', 'El pago fue rechazado'],
  ['CANCELLED', 'released', 'Esta reserva ya no está activa'],
  ['EXPIRED', 'hold_expired', 'Esta reserva ya no está activa'],
  ['DEMO_EXPIRED', null, 'Esta reserva ya no está activa'],
] as const)('detiene el sondeo al recibir %s (%s)', async (status, statusReason, title) => {
  const { read, update } = setup();
  await ready();
  update({ ...reservation, status, statusReason });
  await advance(1000);
  expect(screen.getByRole('heading', { name: title })).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Volver al plano' })).toHaveAttribute('href', `/events/${event.id}`);
  await advance(3000);
  expect(read).toHaveBeenCalledTimes(2);
});

it('con un pago tardío EXPIRED (payment_expired, sin refundStatus) sigue sondeando durante los 60 s posteriores al vencimiento y luego se detiene', async () => {
  jest.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  const { read, update } = setup();
  await ready();
  update({ ...reservation, status: 'EXPIRED', statusReason: 'payment_expired' });
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Se acabó el plazo de pago' })).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Volver al plano' })).toHaveAttribute('href', `/events/${event.id}`);
  // expiresAt del fixture es dos minutos después del inicio del reloj falso (secondsLeft: 120);
  // 178 s más tarde aún no se cruzan los 60 s posteriores al vencimiento.
  await advance(178_000);
  const callsBeforeWindowCloses = read.mock.calls.length;
  expect(callsBeforeWindowCloses).toBeGreaterThan(2);
  await advance(10_000); // cruza el cierre de la ventana (120 s + 60 s = 180 s desde el inicio)
  const callsAfterWindowCloses = read.mock.calls.length;
  expect(callsAfterWindowCloses).toBeGreaterThan(callsBeforeWindowCloses);
  await advance(10_000);
  expect(read.mock.calls.length).toBe(callsAfterWindowCloses);
});

it('muestra la variante "reembolsando" si llega refundStatus=requested dentro de la ventana y sigue sondeando', async () => {
  jest.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  const { read, update } = setup();
  await ready();
  update({ ...reservation, status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: 'requested' });
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Se acabó el plazo de pago' })).toHaveFocus();
  expect(screen.getByText('El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro.')).toBeVisible();
  const calls = read.mock.calls.length;
  await advance(5000);
  expect(read.mock.calls.length).toBeGreaterThan(calls);
});

it('se detiene en cuanto refundStatus pasa a done, sin esperar los 60 s de la ventana', async () => {
  jest.setSystemTime(new Date('2027-01-01T00:00:00Z'));
  const { read, update } = setup();
  await ready();
  update({ ...reservation, status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: 'requested' });
  await advance(1000);
  update({ ...reservation, status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: 'done' });
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Venció; el cobro fue reembolsado' })).toHaveFocus();
  expect(screen.getByText('El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro.')).toBeVisible();
  const calls = read.mock.calls.length;
  await advance(30_000); // bien dentro de lo que habría sido la ventana de 60 s
  expect(read.mock.calls.length).toBe(calls);
});

it.each(['inexistente', 'de otro usuario'])('trata una compra %s como 404 y detiene el sondeo', async () => {
  const { read } = setup(null);
  await ready();
  expect(screen.getByRole('heading', { name: 'No encontramos esta compra' })).toHaveFocus();
  expect(screen.getByRole('link', { name: 'Volver a eventos' })).toHaveAttribute('href', '/');
  await advance(5000);
  expect(read).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.filter(([url]) => url === eventUrl)).toHaveLength(0);
});

it('conserva el último estado durante dos fallas consecutivas y retira el aviso al recuperarse', async () => {
  const { read } = setup();
  await ready();
  read.mockImplementationOnce(() => { throw new TypeError('Sin conexión'); });
  read.mockReturnValueOnce(response(503));
  await advance(1000);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await advance(1000);
  expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión. Reintentando…');
  expect(screen.getByRole('heading', { name: 'Procesando pago' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Resumen de compra' })).toBeVisible();
  await advance(1000);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Procesando pago' })).toBeVisible();
});

it('redirige a login con el motivo y la URL de pago ante un 401 de sondeo', async () => {
  const { read } = setup();
  await ready();
  read.mockReturnValue(response(401, { error: { code: 'unauthorized', message: 'Tu sesión terminó' } }));
  await advance(1000);
  expect(mockPush).toHaveBeenCalledWith(`/login?motivo=sesion&next=/reservations/${reservation.id}`);
  await advance(5000);
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it('pausa con la pestaña oculta y consulta al volver', async () => {
  const { read, update } = setup();
  await ready();
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await advance(5000);
  expect(read).toHaveBeenCalledTimes(1);
  update({ ...reservation, status: 'CONFIRMED', statusReason: 'confirmed' });
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();
});

it('al recargar consulta la reserva actual y retoma el sondeo', async () => {
  const first = setup();
  await ready();
  first.unmount();
  const { read, update } = setup();
  await ready();
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('heading', { name: 'Procesando pago' })).toBeVisible();
  update({ ...reservation, status: 'CONFIRMED', statusReason: 'confirmed' });
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();
  expect(read).toHaveBeenCalledTimes(2);
});
