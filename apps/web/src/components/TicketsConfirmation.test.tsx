import { act, render, screen } from '@testing-library/react';
import type { EmailPreview, Reservation, Ticket } from '@ticketera/contracts';
import { fetchEmailPreview, fetchTickets } from '../lib/tickets';
import { TicketsConfirmation } from './TicketsConfirmation';

jest.mock('../lib/tickets', () => ({ fetchTickets: jest.fn(), fetchEmailPreview: jest.fn() }));

const mockFetchTickets = fetchTickets as jest.MockedFunction<typeof fetchTickets>;
const mockFetchEmailPreview = fetchEmailPreview as jest.MockedFunction<typeof fetchEmailPreview>;

const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164',
  eventId: 'e7c3d8e2-7f1a-4f3a-9c3a-1f0a2b3c4d5e',
  status: 'CONFIRMED',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: 20000,
  expiresAt: '2027-01-01T00:02:00Z',
  secondsLeft: 0,
  statusReason: 'confirmed',
  paymentRejectionReason: null,
  confirmedAt: '2027-01-01T00:01:00Z',
};

function ticket(label: string, suffix: string): Ticket {
  return {
    id: `11111111-1111-1111-1111-00000000000${suffix}`,
    reservationId: reservation.id,
    event: { id: reservation.eventId, name: 'Función de prueba', startsAt: '2027-02-01T20:00:00Z' },
    seat: { seatId: label, label },
    code: `TK-0A1B2C3${suffix}`,
    qrPayload: `TKT1.1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4be${suffix}.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
    qrImage: 'data:image/png;base64,iVBORw0KGgo=',
    issuedAt: '2027-01-01T00:01:30Z',
    usedAt: null,
    demoExpired: false,
  };
}

const tickets: Ticket[] = [ticket('F7', '1'), ticket('F8', '2')];

const email: EmailPreview = {
  reservationId: reservation.id,
  to: 'persona@example.com',
  subject: 'Tus entradas',
  text: 'Gracias por tu compra.',
  status: 'SENT',
  sentAt: '2027-01-01T00:02:00Z',
};

async function ready() {
  await act(async () => {});
}

async function advance(ms: number) {
  await act(() => jest.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  jest.useFakeTimers();
  mockFetchTickets.mockReset();
  mockFetchEmailPreview.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

it('muestra "Emitiendo entradas" con un Skeleton por asiento mientras no hay ninguna entrada', async () => {
  mockFetchTickets.mockResolvedValue([]);
  mockFetchEmailPreview.mockResolvedValue(null);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();

  expect(screen.getByText('Emitiendo entradas')).toBeVisible();
  expect(screen.queryByText('Te enviamos un correo')).not.toBeInTheDocument();
});

it('a los diez segundos sin entradas avisa que llegarán en unos segundos y sigue sondeando', async () => {
  mockFetchTickets.mockResolvedValue([]);
  mockFetchEmailPreview.mockResolvedValue(null);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();
  await advance(9999);
  expect(screen.queryByText('Tus entradas llegarán en unos segundos')).not.toBeInTheDocument();

  await advance(1);
  expect(screen.getByText('Tus entradas llegarán en unos segundos')).toBeVisible();

  const callsBefore = mockFetchTickets.mock.calls.length;
  await advance(1000);
  expect(mockFetchTickets.mock.calls.length).toBeGreaterThan(callsBefore);
});

it('tras dos fallas seguidas del sondeo avisa que las entradas llegarán en unos segundos', async () => {
  mockFetchTickets.mockRejectedValueOnce(new TypeError('Sin conexión'));
  mockFetchTickets.mockRejectedValueOnce(new TypeError('Sin conexión'));
  mockFetchTickets.mockRejectedValueOnce(new TypeError('Sin conexión'));
  mockFetchTickets.mockResolvedValue([]);
  mockFetchEmailPreview.mockResolvedValue(null);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();
  await advance(1000);
  expect(screen.queryByText('Tus entradas llegarán en unos segundos')).not.toBeInTheDocument();

  await advance(1000);
  expect(screen.getByText('Tus entradas llegarán en unos segundos')).toBeVisible();
});

it('cuando llegan tantas entradas como asientos muestra la lista, el aviso de correo y detiene el sondeo de entradas', async () => {
  mockFetchTickets.mockResolvedValueOnce([]);
  mockFetchTickets.mockResolvedValue(tickets);
  mockFetchEmailPreview.mockResolvedValue(email);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();
  await advance(1000);
  await ready();

  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByText('Te enviamos un correo')).toBeVisible();
  expect(screen.getByText(email.subject)).toBeVisible();

  const callsAfterComplete = mockFetchTickets.mock.calls.length;
  await advance(5000);
  expect(mockFetchTickets.mock.calls.length).toBe(callsAfterComplete);
});

it('sondea la vista previa del correo cada dos segundos hasta que deje de estar pendiente', async () => {
  mockFetchTickets.mockResolvedValue(tickets);
  mockFetchEmailPreview.mockResolvedValueOnce(null);
  mockFetchEmailPreview.mockResolvedValueOnce({ ...email, status: 'PENDING', sentAt: null });
  mockFetchEmailPreview.mockResolvedValue(email);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();
  expect(screen.getByText('Enviando…')).toBeVisible();

  await advance(2000);
  expect(screen.getByText('Enviando…')).toBeVisible();

  await advance(2000);
  expect(screen.getByText(email.subject)).toBeVisible();
});

it('enfoca el título "Pago aprobado" una sola vez al entrar a la confirmación', async () => {
  mockFetchTickets.mockResolvedValue(tickets);
  mockFetchEmailPreview.mockResolvedValue(email);

  render(<TicketsConfirmation reservation={reservation} />);
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();

  await ready();
  await advance(1000);
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();
});

it('muestra los asientos y el código de compra junto con el enlace "Volver a eventos"', async () => {
  mockFetchTickets.mockResolvedValue([]);
  mockFetchEmailPreview.mockResolvedValue(null);

  render(<TicketsConfirmation reservation={reservation} />);
  await ready();

  expect(screen.getByText('Tus asientos F7, F8 ya son tuyos.')).toBeVisible();
  expect(screen.getByText('295f1909', { exact: true })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Volver a eventos' })).toHaveAttribute('href', '/');
});
