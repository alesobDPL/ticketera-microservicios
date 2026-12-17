import { seedEvents } from './events.fixture';
import { createHold, fetchActiveHold, fetchEvent, fetchSeatMap, releaseHold } from './reservations';

const event = seedEvents[0];
const reservation = {
  id: 'd630ce34-91a4-431b-9868-f627f1984e14', eventId: event.id, status: 'HELD',
  seats: [{ seatId: 'F7', label: 'F7' }], totalClp: event.priceClp,
  expiresAt: '2027-01-01T00:10:00Z', secondsLeft: 600,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
};
const map = { eventId: event.id, layout: { rows: ['F'], seatsPerRow: 8, aisleAfter: 4 }, seats: [] };
const request = jest.fn();
const originalFetch = globalThis.fetch;

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

afterEach(() => { globalThis.fetch = originalFetch; });

function respond(status: number, body?: unknown) {
  request.mockResolvedValueOnce({ ok: status < 300, status, json: async () => body });
}

it('consulta los datos del evento y el plano en rutas distintas', async () => {
  respond(200, { event });
  respond(200, map);

  await expect(fetchEvent(event.id)).resolves.toEqual(event);
  await expect(fetchSeatMap(event.id)).resolves.toEqual(map);
  expect(request).toHaveBeenNthCalledWith(1, `/api/events/${event.id}`, expect.anything());
  expect(request).toHaveBeenNthCalledWith(2, `/api/events/${event.id}/seats`, expect.anything());
});

it('obtiene, crea y suelta una retención, y devuelve null cuando no hay una activa', async () => {
  respond(200, { reservation });
  respond(404);
  respond(201, { reservation });
  respond(204);

  await expect(fetchActiveHold(event.id)).resolves.toEqual(reservation);
  await expect(fetchActiveHold(event.id)).resolves.toBeNull();
  await expect(createHold(event.id, ['F7'])).resolves.toEqual(reservation);
  await expect(releaseHold(reservation.id)).resolves.toBeUndefined();
  expect(request).toHaveBeenNthCalledWith(1, `/api/reservations/active?eventId=${event.id}`, expect.anything());
  expect(request).toHaveBeenNthCalledWith(3, '/api/reservations', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ eventId: event.id, seatIds: ['F7'] }),
  }));
  expect(request).toHaveBeenNthCalledWith(4, `/api/reservations/${reservation.id}`, expect.objectContaining({ method: 'DELETE' }));
});

it('conserva el error analizado y distingue el HTTP del estado de la reserva', async () => {
  const error = {
    code: 'active_hold_exists', message: 'Ya tienes una retención activa en este evento.',
    status: 'HELD', reservationId: reservation.id,
  };
  respond(409, { error });

  await expect(createHold(event.id, ['F7'])).rejects.toEqual({ status: 409, error });
});
