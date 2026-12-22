import type { EmailPreview, Ticket } from '@ticketera/contracts';
import { fetchEmailPreview, fetchTickets, verifyTicket } from './tickets';

const ticket: Ticket = {
  id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
  reservationId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  event: { id: 'e7c3d8e2-7f1a-4f3a-9c3a-1f0a2b3c4d5e', name: 'Función de prueba', startsAt: '2027-01-01T00:00:00Z' },
  seat: { seatId: 'F7', label: 'F7' },
  code: 'TK-0A1B2C3D',
  qrPayload: 'TKT1.1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  qrImage: 'data:image/png;base64,iVBORw0KGgo=',
  issuedAt: '2027-01-01T00:00:00Z',
  usedAt: null,
  demoExpired: false,
};

const emailPreview: EmailPreview = {
  reservationId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  to: 'alguien@demo.local',
  subject: 'Tus entradas',
  text: 'Gracias por tu compra.',
  status: 'SENT',
  sentAt: '2027-01-01T00:05:00Z',
};

const request = jest.fn();
const originalFetch = globalThis.fetch;

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

afterEach(() => { globalThis.fetch = originalFetch; });

function respond(status: number, body?: unknown) {
  request.mockResolvedValueOnce({
    ok: status < 300,
    status,
    json: async () => body,
    headers: new Headers(),
  });
}

it('pide las entradas de una reserva con credentials same-origin', async () => {
  respond(200, { tickets: [ticket] });

  await expect(fetchTickets('d630ce34-91a4-431b-9868-f627f1984e14')).resolves.toEqual([ticket]);
  expect(request).toHaveBeenCalledWith(
    '/api/tickets?reservationId=d630ce34-91a4-431b-9868-f627f1984e14',
    expect.objectContaining({ credentials: 'same-origin' }),
  );
});

it('pide todas las entradas de la sesión cuando no se pasa reservationId', async () => {
  respond(200, { tickets: [ticket] });

  await expect(fetchTickets()).resolves.toEqual([ticket]);
  expect(request).toHaveBeenCalledWith('/api/tickets', expect.objectContaining({ credentials: 'same-origin' }));
});

it('lanza si la respuesta no cumple el esquema', async () => {
  respond(200, { tickets: [{ ...ticket, code: 'no-valido' }] });

  await expect(fetchTickets()).rejects.toThrow();
});

it('valida una entrada enviando el qrPayload al verificador', async () => {
  respond(200, { result: 'valid', usedAt: null });

  await expect(verifyTicket(ticket.id, ticket.qrPayload!)).resolves.toEqual({ result: 'valid', usedAt: null });
  expect(request).toHaveBeenCalledWith(`/api/tickets/${ticket.id}/verify`, expect.objectContaining({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qrPayload: ticket.qrPayload }),
  }));
});

it('obtiene la vista previa del correo y devuelve null ante 404', async () => {
  respond(200, { email: emailPreview });
  respond(404);

  await expect(fetchEmailPreview(emailPreview.reservationId)).resolves.toEqual(emailPreview);
  await expect(fetchEmailPreview(emailPreview.reservationId)).resolves.toBeNull();
  expect(request).toHaveBeenCalledWith(
    `/api/reservations/${emailPreview.reservationId}/email`,
    expect.objectContaining({ credentials: 'same-origin' }),
  );
});

it('conserva el error analizado cuando la verificación falla', async () => {
  const error = { code: 'invalid_request', message: 'Solicitud inválida.' };
  respond(400, { error });

  await expect(verifyTicket(ticket.id, 'no-valido')).rejects.toEqual({ status: 400, error });
});
