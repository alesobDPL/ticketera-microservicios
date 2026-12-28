import { ERROR_CODES, IDEMPOTENCY_KEY_HEADER, type Me, type Reservation, type SeatMapResponse } from '@ticketera/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { seedEvents } from '../lib/events.fixture';
import { DemoModeProvider, useDemoMode } from './DemoModeProvider';
import { EventDetail } from './EventDetail';
import { SessionProvider } from './SessionProvider';

const event = seedEvents[0];
const eventUrl = `/api/events/${event.id}`;
const activeUrl = `/api/reservations/active?eventId=${event.id}`;
const user: Me['user'] = { id: event.id, name: 'Puma Turquesa', type: 'guest' };
const reservation: Reservation = {
  id: 'd630ce34-91a4-431b-9868-f627f1984e14', eventId: event.id, status: 'HELD',
  seats: [{ seatId: 'F7', label: 'F7' }], totalClp: event.priceClp,
  expiresAt: '2027-01-01T00:10:00Z', secondsLeft: 600,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
  refundStatus: null,
};
const payUrl = `/api/reservations/${reservation.id}/pay`;
const map: SeatMapResponse = {
  eventId: event.id, layout: { rows: ['F'], seatsPerRow: 8, aisleAfter: 4 },
  seats: Array.from({ length: 8 }, (_, index) => ({
    seatId: `F${index + 1}`, label: `F${index + 1}`, row: 'F', number: index + 1, status: 'available',
  })),
};
const request = jest.fn();
const mockPush = jest.fn();
const originalFetch = globalThis.fetch;

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

function response(status: number, body?: unknown) {
  return { status, ok: status < 300, json: async () => body };
}

function apiError(status: number, code: string, extra = {}) {
  return response(status, { error: { code, message: code, ...extra } });
}

function setup(authenticated = true, initial: Partial<typeof defaultRoutes> = {}) {
  const routes = { ...defaultRoutes, ...initial };
  request.mockImplementation(async (url: string) => {
    switch (url) {
      case '/api/me': return authenticated ? response(200, { user }) : response(401);
      case '/api/auth/guest': return response(201, { user });
      case eventUrl: return routes.event();
      case `${eventUrl}/seats`: return routes.seats();
      case activeUrl: return routes.active();
      case '/api/reservations': return routes.create();
      case payUrl: return routes.pay();
      case `/api/reservations/${reservation.id}`: return routes.release();
      default: throw new Error(`Ruta inesperada ${url}`);
    }
  });
  render(<SessionProvider><EventDetail eventId={event.id} /></SessionProvider>);
  return routes;
}

const defaultRoutes = {
  event: () => response(200, { event }),
  seats: () => response(200, map),
  active: () => response(404),
  create: () => response(201, { reservation }),
  release: () => response(204),
  pay: (): ReturnType<typeof response> | Promise<ReturnType<typeof response>> => response(202, {
    reservation: { ...reservation, status: 'PAYMENT_PENDING' },
  }),
};

function seat(id: string) {
  return screen.getByRole('button', { name: new RegExp(`^Asiento ${id},`) });
}

async function press(name: string | RegExp) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

async function ready() {
  await act(async () => {});
}

beforeEach(() => {
  sessionStorage.clear();
  jest.useFakeTimers();
  jest.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  request.mockReset();
  mockPush.mockReset();
  globalThis.fetch = request;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

it('retoma la reserva activa al abrir y bloquea el plano', async () => {
  setup().active = () => response(200, { reservation });
  await ready();

  expect(seat('F7')).toHaveAccessibleName('Asiento F7, retenido por ti');
  expect(seat('F1')).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByText('Retomaste tu reserva')).toBeVisible();
  expect(screen.getByRole('button', { name: /^Pagar \(simulado\)/ })).toBeEnabled();
});

it('limita a seis los asientos elegidos', async () => {
  setup();
  await ready();
  for (let index = 1; index <= 7; index++) fireEvent.click(seat(`F${index}`));

  expect(screen.getByText('Máximo 6 asientos por compra')).toHaveAttribute('aria-live', 'polite');
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, disponible');
});

it('entra como invitado y retiene la misma selección', async () => {
  setup(false);
  await ready();
  fireEvent.click(seat('F7'));
  await press('Entrar como demo y retener');

  const urls = request.mock.calls.map(([url]) => url);
  expect(urls.indexOf('/api/auth/guest')).toBeLessThan(urls.indexOf('/api/reservations'));
  expect(request).toHaveBeenCalledWith('/api/reservations', expect.objectContaining({
    body: JSON.stringify({ eventId: event.id, seatIds: ['F7'] }),
  }));
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, retenido por ti');
});

it('quita los asientos en conflicto, conserva los demás y refresca el plano', async () => {
  const routes = setup();
  routes.create = () => apiError(409, 'seats_unavailable', { seats: ['F7', 'F8'] });
  await ready();
  for (const id of ['F6', 'F7', 'F8']) fireEvent.click(seat(id));
  await press('Retener asientos');

  expect(screen.getByText('Esos asientos ya no están disponibles: F7, F8')).toBeVisible();
  expect(seat('F6')).toHaveAccessibleName('Asiento F6, seleccionado');
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, disponible');
  expect(seat('F8')).toHaveAccessibleName('Asiento F8, disponible');
  expect(request.mock.calls.filter(([url]) => url === `${eventUrl}/seats`)).toHaveLength(2);
});

it('recupera la retención que ya existe después del 409', async () => {
  const routes = setup();
  routes.create = () => {
    routes.active = () => response(200, { reservation });
    return apiError(409, 'active_hold_exists', { reservationId: reservation.id });
  };
  await ready();
  fireEvent.click(seat('F7'));
  await press('Retener asientos');

  expect(seat('F7')).toHaveAccessibleName('Asiento F7, retenido por ti');
  expect(screen.getByText('Retomaste tu reserva')).toBeVisible();
});

it('muestra el tiempo real de espera del límite de intentos', async () => {
  setup().create = () => apiError(429, 'rate_limited', { retryAfterSeconds: 12 });
  await ready();
  fireEvent.click(seat('F7'));
  await press('Retener asientos');

  expect(screen.getByRole('alert')).toHaveTextContent(/^Demasiados intentos\. Prueba de nuevo en 12 s$/);
});

it('al llegar al tope de asientos por conexión, muestra su texto y conserva la selección', async () => {
  setup().create = () => apiError(409, 'ip_seat_limit');
  await ready();
  fireEvent.click(seat('F7'));
  await press('Retener asientos');

  expect(screen.getByRole('alert')).toHaveTextContent(ERROR_CODES.ip_seat_limit.message);
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, seleccionado');
});

it('al llegar al tope de invitados, muestra su texto, conserva la selección y no retiene', async () => {
  setup(false);
  const routes = request.getMockImplementation()!;
  request.mockImplementation(async (url: string) =>
    url === '/api/auth/guest' ? apiError(429, 'guest_limit_reached') : routes(url));
  await ready();
  fireEvent.click(seat('F7'));
  await press('Entrar como demo y retener');

  expect(screen.getByRole('alert')).toHaveTextContent(ERROR_CODES.guest_limit_reached.message);
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, seleccionado');
  expect(request.mock.calls.filter(([url]) => url === '/api/reservations')).toHaveLength(0);
});

it.each(['event', 'seats', 'active', 'create', 'release'] as const)('redirige por un 401 de %s', async (route) => {
  setup(true, {
    active: route === 'release' ? () => response(200, { reservation }) : defaultRoutes.active,
    [route]: () => apiError(401, 'unauthorized'),
  });
  await ready();
  if (route === 'create') {
    fireEvent.click(seat('F7'));
    await press('Retener asientos');
  }
  if (route === 'release') await press('Soltar asientos');

  expect(mockPush).toHaveBeenCalledWith(`/login?motivo=sesion&next=/events/${event.id}`);
});

it('redirige por el 401 del plano aunque fallen primero los datos del evento', async () => {
  setup(true, {
    event: () => apiError(503, 'catalog_unavailable'),
    seats: () => apiError(401, 'unauthorized'),
  });
  await ready();
  expect(mockPush).toHaveBeenCalledWith(`/login?motivo=sesion&next=/events/${event.id}`);
});

it.each([false, true])('confirma el vencimiento con la API (activa: %s)', async (active) => {
  const routes = setup();
  routes.active = () => response(200, { reservation: { ...reservation, secondsLeft: 1 } });
  await ready();
  routes.active = () => active ? response(200, { reservation }) : response(404);
  await act(() => jest.advanceTimersByTimeAsync(1_000));

  expect(request.mock.calls.filter(([url]) => url === activeUrl)).toHaveLength(2);
  if (active) {
    expect(seat('F7')).toHaveAccessibleName('Asiento F7, retenido por ti');
    expect(screen.getByRole('button', { name: 'Soltar asientos' })).toBeVisible();
  } else {
    expect(screen.getByText('Tu reserva venció')).toBeVisible();
    await press('Elegir de nuevo');
    expect(screen.getByRole('button', { name: 'Retener asientos' })).toBeDisabled();
  }
});

it('suelta la reserva y limpia la selección', async () => {
  const routes = setup();
  routes.active = () => response(200, { reservation });
  await ready();
  routes.active = () => response(404);
  await press('Soltar asientos');

  expect(screen.getByText('Soltaste tus asientos')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retener asientos' })).toBeDisabled();
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, disponible');
});

it('mantiene el plano ante dos fallas de sondeo y recupera la conexión', async () => {
  const routes = setup();
  await ready();
  routes.seats = () => { throw new TypeError('Sin red'); };
  await act(() => jest.advanceTimersByTimeAsync(4_000));

  expect(screen.getByText('Sin conexión. Reintentando…')).toBeVisible();
  expect(seat('F7')).toBeEnabled();
  routes.seats = () => response(200, map);
  await act(() => jest.advanceTimersByTimeAsync(2_000));
  expect(screen.queryByText('Sin conexión. Reintentando…')).not.toBeInTheDocument();
});

it('quita de la selección los asientos que dejan de estar disponibles en el sondeo', async () => {
  const routes = setup();
  await ready();
  for (const id of ['F6', 'F7']) fireEvent.click(seat(id));
  routes.seats = () => response(200, {
    ...map, seats: map.seats.map((item) => item.seatId === 'F7' ? { ...item, status: 'held' } : item),
  });
  await act(() => jest.advanceTimersByTimeAsync(2_000));

  expect(screen.getByText('Esos asientos ya no están disponibles: F7')).toBeVisible();
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, retenido por otra persona');
  expect(seat('F6')).toHaveAccessibleName('Asiento F6, seleccionado');
});

it('permite reintentar una carga fallida', async () => {
  const routes = setup(true, { seats: () => apiError(503, 'reservations_unavailable') });
  await ready();
  expect(screen.getByRole('alert')).toBeVisible();
  routes.seats = () => response(200, map);
  await press('Reintentar');
  expect(seat('F7')).toBeVisible();
});

const payName = /^Pagar \(simulado\)/;
const activeHold = () => response(200, { reservation });

it('bloquea ambas acciones durante el pago, el doble clic envía una sola petición y el 202 navega', async () => {
  let finishPayment!: (value: ReturnType<typeof response>) => void;
  const pending = new Promise<ReturnType<typeof response>>((resolve) => { finishPayment = resolve; });
  setup(true, { active: activeHold, pay: () => pending });
  await ready();
  const pay = screen.getByRole('button', { name: payName });

  act(() => {
    fireEvent.click(pay);
    fireEvent.click(pay);
  });
  expect(request.mock.calls.filter(([url]) => url === payUrl)).toHaveLength(1);
  expect(pay).toBeDisabled();
  expect(pay).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('button', { name: 'Soltar asientos' })).toBeDisabled();
  expect(seat('F1')).toHaveAttribute('aria-disabled', 'true');

  await act(async () => { finishPayment(response(202, { reservation: { ...reservation, status: 'PAYMENT_PENDING' } })); });
  expect(mockPush).toHaveBeenCalledWith(`/reservations/${reservation.id}`);
});

it('navega sin mostrar un error cuando otra pestaña ya inició el pago', async () => {
  setup(true, { active: activeHold, pay: () => apiError(409, 'payment_already_started', { status: 'PAYMENT_PENDING' }) });
  await ready();
  await press(payName);
  expect(mockPush).toHaveBeenCalledWith(`/reservations/${reservation.id}`);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('muestra el estado Venció después del 409 de pago', async () => {
  const routes = setup(true, { active: activeHold });
  routes.pay = () => {
    routes.active = () => response(404);
    return apiError(409, 'reservation_expired', { status: 'EXPIRED' });
  };
  await ready();
  await press(payName);
  expect(screen.getByText('Tu reserva venció')).toBeVisible();
  expect(screen.queryByRole('button', { name: payName })).not.toBeInTheDocument();
  await press('Elegir de nuevo');
  expect(seat('F1')).toBeEnabled();
});

it.each([429, 503, 'sin conexión'])('ofrece reintentar el pago con la misma clave ante %s', async (failure) => {
  const routes = setup(true, { active: activeHold, pay: () => {
    if (failure === 'sin conexión') throw new TypeError('Sin red');
    return failure === 429
      ? apiError(429, 'rate_limited', { retryAfterSeconds: 12 })
      : apiError(503, 'reservations_unavailable');
  } });
  await ready();
  await press(payName);
  expect(screen.getByRole('alert')).toBeVisible();
  if (failure === 429) expect(screen.getByRole('alert')).toHaveTextContent('Demasiados intentos. Prueba de nuevo en 12 s');
  if (failure === 'sin conexión') expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión.');

  routes.pay = defaultRoutes.pay;
  await press('Reintentar');
  const payments = request.mock.calls.filter(([url]) => url === payUrl);
  expect(payments).toHaveLength(2);
  const key = sessionStorage.getItem(`ticketera:pay-key:${reservation.id}`);
  expect(key).toBeTruthy();
  for (const [, init] of payments) expect(init.headers[IDEMPOTENCY_KEY_HEADER]).toBe(key);
  expect(mockPush).toHaveBeenCalledWith(`/reservations/${reservation.id}`);
});

it.each([false, true])('muestra el pago en curso con el plano bloqueado (por sondeo: %s)', async (poll) => {
  const pending = () => response(200, { reservation: { ...reservation, status: 'PAYMENT_PENDING' } });
  const routes = setup(true, { active: poll ? activeHold : pending });
  await ready();
  if (poll) {
    routes.active = pending;
    await act(() => jest.advanceTimersByTimeAsync(2_000));
  }
  expect(screen.getByText('Tienes un pago en curso')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Ver estado del pago' })).toHaveAttribute('href', `/reservations/${reservation.id}`);
  expect(screen.queryByRole('region', { name: 'Resumen de compra' })).not.toBeInTheDocument();
  expect(seat('F1')).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(seat('F1'));
  expect(seat('F1')).toHaveAttribute('aria-pressed', 'false');
});

class FakeEventSource {
  static last: FakeEventSource;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeEventSource.last = this; }
  close() {}
}

function DemoProbe() {
  const { activeReservation, connection } = useDemoMode();
  return (
    <>
      <output data-testid="active-reservation">
        {activeReservation ? `${activeReservation.id} ${activeReservation.status}` : 'ninguna'}
      </output>
      <output data-testid="connection">{connection}</output>
    </>
  );
}

async function setupDemo(routes: Partial<typeof defaultRoutes> = {}) {
  const current = { ...defaultRoutes, ...routes };
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  request.mockImplementation(async (url: string) => {
    switch (url) {
      case '/api/me': return response(200, { user });
      case eventUrl: return current.event();
      case `${eventUrl}/seats`: return current.seats();
      case activeUrl: return current.active();
      case '/api/reservations': return current.create();
      case `/api/reservations/${reservation.id}`: return current.release();
      default: throw new Error(`Ruta inesperada ${url}`);
    }
  });
  const tree = (page: boolean) => (
    <SessionProvider>
      <DemoModeProvider>
        <DemoProbe />
        {page && <EventDetail eventId={event.id} />}
      </DemoModeProvider>
    </SessionProvider>
  );
  const view = render(tree(true));
  await ready();
  return { routes: current, leave: () => view.rerender(tree(false)) };
}

function activeReservation() {
  return screen.getByTestId('active-reservation');
}

afterEach(() => window.localStorage.clear());

it('registra como activa la reserva recién retenida y la limpia al soltarla', async () => {
  const { routes } = await setupDemo();
  expect(activeReservation()).toHaveTextContent('ninguna');
  fireEvent.click(seat('F7'));
  await press('Retener asientos');
  expect(activeReservation()).toHaveTextContent(`${reservation.id} HELD`);

  routes.active = () => response(404);
  await press('Soltar asientos');
  expect(activeReservation()).toHaveTextContent('ninguna');
});

it.each(['HELD', 'PAYMENT_PENDING'] as const)('registra la reserva %s retomada y la limpia al desmontar', async (status) => {
  const { leave } = await setupDemo({ active: () => response(200, { reservation: { ...reservation, status } }) });
  expect(activeReservation()).toHaveTextContent(`${reservation.id} ${status}`);
  leave();
  expect(activeReservation()).toHaveTextContent('ninguna');
});

it('limpia la reserva activa cuando vence y el sondeo lo refleja en el plano en 2 s', async () => {
  const { routes } = await setupDemo({ active: activeHold });
  expect(activeReservation()).toHaveTextContent(reservation.id);
  routes.active = () => response(404);
  await act(() => jest.advanceTimersByTimeAsync(2_000));

  expect(screen.getByText('Tu reserva venció')).toBeVisible();
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, disponible');
  expect(activeReservation()).toHaveTextContent('ninguna');
});

it('con la consola desconectada, "Pagar (simulado)" sigue habilitado', async () => {
  window.localStorage.setItem('ticketera.demo', 'true');
  await setupDemo({ active: activeHold });
  await act(async () => { FakeEventSource.last.onerror?.(); });

  expect(screen.getByTestId('connection')).toHaveTextContent('disconnected');
  expect(screen.getByRole('button', { name: payName })).toBeEnabled();
});
