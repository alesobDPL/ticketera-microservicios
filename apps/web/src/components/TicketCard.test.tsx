import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Ticket } from '@ticketera/contracts';
import { verifyTicket } from '../lib/tickets';
import { TicketCard } from './TicketCard';

jest.mock('../lib/tickets', () => ({ verifyTicket: jest.fn() }));

const mockVerifyTicket = verifyTicket as jest.MockedFunction<typeof verifyTicket>;

const ticket: Ticket = {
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
};

beforeEach(() => {
  mockVerifyTicket.mockReset();
});

it('muestra el asiento, el código y el QR con su alt', () => {
  render(<TicketCard ticket={ticket} />);

  expect(screen.getByText('Asiento F7')).toBeVisible();
  expect(screen.getByText('TK-0A1B2C3D')).toBeVisible();
  expect(screen.getByRole('img', { name: 'QR de la entrada, asiento F7' })).toBeVisible();
});

it('valida la entrada con el qrPayload y anuncia el resultado en una región viva', async () => {
  mockVerifyTicket.mockResolvedValueOnce({ result: 'valid', usedAt: null });
  render(<TicketCard ticket={ticket} />);

  const button = screen.getByRole('button', { name: 'Probar validación' });
  await act(async () => { fireEvent.click(button); });

  expect(mockVerifyTicket).toHaveBeenCalledWith(ticket.id, ticket.qrPayload);
  const region = await screen.findByRole('status');
  expect(region).toHaveAttribute('aria-live', 'polite');
  expect(region).toHaveTextContent('Entrada válida');
  expect(button).not.toBeDisabled();
});

it('muestra "ya se usó" cuando la segunda validación encuentra la entrada usada', async () => {
  mockVerifyTicket.mockResolvedValueOnce({ result: 'valid', usedAt: null });
  mockVerifyTicket.mockResolvedValueOnce({ result: 'already_used', usedAt: '2027-01-01T20:05:00Z' });
  render(<TicketCard ticket={ticket} />);

  const button = screen.getByRole('button', { name: 'Probar validación' });
  await act(async () => { fireEvent.click(button); });
  await screen.findByText('Entrada válida');
  await act(async () => { fireEvent.click(button); });

  expect(await screen.findByText('Esta entrada ya se usó')).toBeVisible();
});

it('deshabilita el botón y lo marca aria-busy mientras valida', async () => {
  let resolveVerify!: (value: { result: 'valid'; usedAt: null }) => void;
  mockVerifyTicket.mockReturnValueOnce(new Promise((resolve) => { resolveVerify = resolve; }));
  render(<TicketCard ticket={ticket} />);

  const button = screen.getByRole('button', { name: 'Probar validación' });
  fireEvent.click(button);

  await waitFor(() => expect(button).toBeDisabled());
  expect(button).toHaveAttribute('aria-busy', 'true');

  await act(async () => { resolveVerify({ result: 'valid', usedAt: null }); });
  await waitFor(() => expect(button).not.toBeDisabled());
});

it('muestra un error de red con InlineError en vez del resultado', async () => {
  mockVerifyTicket.mockRejectedValueOnce(new Error('network down'));
  render(<TicketCard ticket={ticket} />);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Probar validación' })); });

  expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos validar la entrada.');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('muestra el chip "Demo vencida" sin QR ni botón cuando la entrada venció', () => {
  render(<TicketCard ticket={{ ...ticket, qrPayload: null, qrImage: null, demoExpired: true }} />);

  expect(screen.getByText('Demo vencida')).toBeVisible();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Probar validación' })).not.toBeInTheDocument();
});
