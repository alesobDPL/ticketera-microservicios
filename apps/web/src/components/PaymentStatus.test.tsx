import { render, screen } from '@testing-library/react';
import type { Reservation } from '@ticketera/contracts';
import { PaymentStatus } from './PaymentStatus';

const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164',
  eventId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  status: 'PAYMENT_PENDING',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: 24000,
  expiresAt: '2027-01-01T00:02:00Z',
  secondsLeft: 120,
  statusReason: null,
  paymentRejectionReason: null,
  refundStatus: null,
  confirmedAt: null,
};

it('muestra Procesando como icono, título y texto en una región viva, sin acciones', () => {
  render(<PaymentStatus reservation={reservation} delayed={false} />);
  const status = screen.getByRole('status');
  expect(status).toHaveAttribute('aria-live', 'polite');
  expect(status.querySelector('svg')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Procesando pago' })).toBeVisible();
  expect(screen.getByText('Esto suele tardar unos segundos. No cierres ni pagues de nuevo.')).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByText('Está tardando más de lo normal. Seguimos intentando.')).not.toBeInTheDocument();
});

it('añade el aviso de demora y conserva el estado Procesando', () => {
  render(<PaymentStatus reservation={reservation} delayed />);
  expect(screen.getByRole('heading', { name: 'Procesando pago' })).toBeVisible();
  expect(screen.getByText('Está tardando más de lo normal. Seguimos intentando.')).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

const finals = [
  ['CONFIRMED', 'confirmed', 'Pago aprobado', 'Tus asientos F7, F8 ya son tuyos.', 'Volver a eventos', '/'],
  ['CANCELLED', 'payment_rejected', 'El pago fue rechazado', 'No se cobró nada y liberamos tus asientos.', 'Volver al plano', `/events/${reservation.eventId}`],
  ['EXPIRED', 'payment_expired', 'Se acabó el plazo de pago', 'Liberamos tus asientos.', 'Volver al plano', `/events/${reservation.eventId}`],
  ['CANCELLED', 'released', 'Esta reserva ya no está activa', null, 'Volver al plano', `/events/${reservation.eventId}`],
  ['EXPIRED', 'hold_expired', 'Esta reserva ya no está activa', null, 'Volver al plano', `/events/${reservation.eventId}`],
  ['DEMO_EXPIRED', null, 'Esta reserva ya no está activa', null, 'Volver al plano', `/events/${reservation.eventId}`],
] as const;

it.each(finals)('muestra el estado %s (%s) y enfoca su título al finalizar', (status, statusReason, title, message, action, href) => {
  const { rerender } = render(<PaymentStatus reservation={reservation} delayed />);
  rerender(<PaymentStatus reservation={{ ...reservation, status, statusReason }} delayed={false} />);
  const region = screen.getByRole('status');
  expect(region).toHaveAttribute('aria-live', 'polite');
  expect(region.querySelector('svg')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: title })).toHaveFocus();
  if (message) expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByRole('link', { name: action })).toHaveAttribute('href', href);
  expect(screen.queryByText('Está tardando más de lo normal. Seguimos intentando.')).not.toBeInTheDocument();
});

it('muestra el código de compra de ocho caracteres en Aprobado', () => {
  render(<PaymentStatus reservation={{ ...reservation, status: 'CONFIRMED', statusReason: 'confirmed' }} delayed={false} />);
  expect(screen.getByText('Código de compra:')).toBeVisible();
  expect(screen.getByText('295f1909', { exact: true })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Pago aprobado' })).toHaveFocus();
});

it('muestra 404 con un enlace a los eventos y sin icono', () => {
  render(<PaymentStatus reservation={null} delayed={false} />);
  expect(screen.getByRole('heading', { name: 'No encontramos esta compra' })).toHaveFocus();
  expect(screen.getByRole('status').querySelector('svg')).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Volver a eventos' })).toHaveAttribute('href', '/');
});
