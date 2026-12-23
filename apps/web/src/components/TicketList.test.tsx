import { fireEvent, render, screen } from '@testing-library/react';
import type { Ticket } from '@ticketera/contracts';
import { TicketList } from './TicketList';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const mockPush = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));

function respondWith(body: unknown) {
  request.mockResolvedValueOnce({ ok: true, json: async () => body } as Response);
}

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
    reservationId: 'd630ce34-91a4-431b-9868-f627f1984e14',
    event: { id: 'e7c3d8e2-7f1a-4f3a-9c3a-1f0a2b3c4d5e', name: 'Función de prueba', startsAt: '2027-01-01T20:00:00Z' },
    seat: { seatId: 'F7', label: 'F7' },
    code: 'TK-0A1B2C3D',
    qrPayload: 'TKT1.1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    qrImage: 'data:image/png;base64,iVBORw0KGgo=',
    issuedAt: '2027-01-01T00:00:00Z',
    usedAt: null,
    demoExpired: false,
    ...overrides,
  };
}

beforeEach(() => {
  request.mockReset();
  mockPush.mockReset();
  globalThis.fetch = request;
});

it('señala la carga mientras la petición sigue pendiente', () => {
  request.mockImplementation(() => new Promise(() => {}));

  render(<TicketList />);

  expect(screen.getByRole('heading', { level: 1, name: 'Mis entradas' })).toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Cargando tus entradas' })).toHaveAttribute('aria-busy', 'true');
});

it('muestra el estado vacío con un enlace a los eventos', async () => {
  respondWith({ tickets: [] });

  render(<TicketList />);

  expect(await screen.findByText('Aún no tienes entradas')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver eventos' })).toHaveAttribute('href', '/');
});

it('muestra las entradas agrupadas por evento, más reciente primero, y reintenta al pulsar tras un error', async () => {
  request.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) } as Response);
  const ticketA = ticket({
    id: '2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bea',
    issuedAt: '2027-01-01T00:00:00Z',
  });
  const ticketB = ticket({
    id: '3b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4beb',
    issuedAt: '2027-01-02T00:00:00Z',
    event: { id: 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d', name: 'Otro evento', startsAt: '2027-02-01T20:00:00Z' },
    seat: { seatId: 'G1', label: 'G1' },
  });
  respondWith({ tickets: [ticketA, ticketB] });

  render(<TicketList />);

  expect(await screen.findByText('No pudimos cargar tus entradas. Prueba de nuevo.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

  const headings = await screen.findAllByRole('heading', { level: 2 });
  expect(headings.map((heading) => heading.textContent)).toEqual(['Otro evento', 'Función de prueba']);
  expect(request).toHaveBeenCalledTimes(2);
});

it('redirige a login con next=/tickets ante un 401', async () => {
  request.mockResolvedValueOnce({
    ok: false,
    status: 401,
    json: async () => ({ error: { code: 'unauthorized', message: 'Tu sesión terminó' } }),
  } as Response);

  render(<TicketList />);

  await screen.findByRole('heading', { level: 1, name: 'Mis entradas' });
  expect(mockPush).toHaveBeenCalledWith('/login?motivo=sesion&next=/tickets');
});
