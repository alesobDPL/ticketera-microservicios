import { expireReservation, setDemoFault } from './demo';

const reservation = {
  id: 'd630ce34-91a4-431b-9868-f627f1984e14', eventId: '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e', status: 'DEMO_EXPIRED',
  seats: [{ seatId: 'F7', label: 'F7' }], totalClp: 12000,
  expiresAt: '2027-01-01T00:10:00Z', secondsLeft: 0,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
  refundStatus: null,
};
const request = jest.fn();
const originalFetch = globalThis.fetch;

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

afterEach(() => { globalThis.fetch = originalFetch; });

function respond(status: number, body?: unknown, headers: Record<string, string> = {}) {
  request.mockResolvedValueOnce({
    ok: status < 300, status, json: async () => body,
    headers: { get: (name: string) => headers[name] ?? null },
  });
}

it('activa una falla y devuelve el estado recibido', async () => {
  const fault = { mode: 'fail', secondsLeft: 120 };
  respond(200, { fault });

  await expect(setDemoFault('fail')).resolves.toEqual(fault);
  expect(request).toHaveBeenCalledWith('/api/demo/faults', {
    credentials: 'same-origin', cache: 'no-store', method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'fail' }),
  });
});

it('vence una reserva activa y devuelve la reserva actualizada', async () => {
  respond(200, { reservation });

  await expect(expireReservation(reservation.id)).resolves.toEqual(reservation);
  expect(request).toHaveBeenCalledWith(`/api/demo/reservations/${reservation.id}/expire`, expect.objectContaining({
    method: 'POST',
  }));
});

it('conserva la forma del error, incluido el 409 por estado no vencible', async () => {
  const error = { code: 'reservation_not_expirable', message: 'Esta reserva ya no se puede vencer.', status: 'CONFIRMED' };
  respond(409, { error });

  await expect(expireReservation(reservation.id)).rejects.toEqual({ status: 409, error });
});

it('agrega los segundos de espera del 429 cuando el error no los trae', async () => {
  respond(429, { error: { code: 'demo_rate_limited', message: 'Espera un poco.' } }, { 'Retry-After': '7' });

  await expect(setDemoFault('fail')).rejects.toEqual({
    status: 429,
    error: { code: 'demo_rate_limited', message: 'Espera un poco.', retryAfterSeconds: 7 },
  });
});
