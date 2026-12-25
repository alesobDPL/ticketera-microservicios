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
  ['DEMO_EXPIRED', null, 'Demo vencida', 'Las compras de invitados duran 30 minutos. Liberamos tus asientos.', 'Volver al plano', `/events/${reservation.eventId}`],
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

const expiredRefundVariants = [
  ['requested', 'Se acabó el plazo de pago', 'El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro.'],
  ['done', 'Venció; el cobro fue reembolsado', 'El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro.'],
] as const;

it.each(expiredRefundVariants)(
  'muestra la variante de pago tardío con refundStatus %s, con ícono de reloj y enfoca su título',
  (refundStatus, title, message) => {
    const { rerender } = render(<PaymentStatus reservation={reservation} delayed />);
    rerender(
      <PaymentStatus
        reservation={{ ...reservation, status: 'EXPIRED', statusReason: 'payment_expired', refundStatus }}
        delayed={false}
      />,
    );
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region.querySelector('svg')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: title })).toHaveFocus();
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Volver al plano' })).toHaveAttribute('href', `/events/${reservation.eventId}`);
    expect(screen.queryByText('Está tardando más de lo normal. Seguimos intentando.')).not.toBeInTheDocument();
  },
);

it('distingue las tres variantes de vencido (sin pago tardío, reembolsando, reembolsado) por título y texto, no solo por color', () => {
  const base = { ...reservation, status: 'EXPIRED', statusReason: 'payment_expired' } as const;
  const sinPagoTardio = render(<PaymentStatus reservation={{ ...base, refundStatus: null }} delayed={false} />);
  expect(screen.getByRole('heading', { name: 'Se acabó el plazo de pago' })).toBeVisible();
  expect(screen.getByText('Liberamos tus asientos.')).toBeVisible();
  sinPagoTardio.unmount();

  const reembolsando = render(<PaymentStatus reservation={{ ...base, refundStatus: 'requested' }} delayed={false} />);
  expect(screen.getByRole('heading', { name: 'Se acabó el plazo de pago' })).toBeVisible();
  expect(screen.getByText('El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro.')).toBeVisible();
  reembolsando.unmount();

  render(<PaymentStatus reservation={{ ...base, refundStatus: 'done' }} delayed={false} />);
  expect(screen.getByRole('heading', { name: 'Venció; el cobro fue reembolsado' })).toBeVisible();
  expect(screen.getByText('El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro.')).toBeVisible();

  // Las tres variantes comparten el mismo título ("Se acabó el plazo de pago") o difieren de él,
  // pero el cuerpo de cada una es único: nunca se distinguen solo por color.
  const bodies = [
    'Liberamos tus asientos.',
    'El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro.',
    'El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro.',
  ];
  expect(new Set(bodies).size).toBe(3);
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

it('muestra el paso actual mientras procesa, dentro de la región viva', () => {
  render(<PaymentStatus reservation={reservation} delayed={false} step="Cobrando en la pasarela" />);
  expect(screen.getByRole('status')).toContainElement(screen.getByText('Paso actual: Cobrando en la pasarela'));
});

it.each([undefined, null, ''])('sin paso (%p) no muestra "Paso actual"', (step) => {
  render(<PaymentStatus reservation={reservation} delayed={false} step={step} />);
  expect(screen.queryByText(/Paso actual/)).not.toBeInTheDocument();
});

it('no muestra el paso actual fuera de "Procesando"', () => {
  render(
    <PaymentStatus reservation={{ ...reservation, status: 'CONFIRMED', statusReason: 'confirmed' }} delayed={false}
      step="Cobro aprobado" />,
  );
  expect(screen.queryByText(/Paso actual/)).not.toBeInTheDocument();
});

it('muestra "Demo vencida" con ícono de reloj y enfoca su título', () => {
  render(<PaymentStatus reservation={{ ...reservation, status: 'DEMO_EXPIRED', statusReason: 'confirmed' }} delayed={false} />);
  expect(screen.getByRole('heading', { name: 'Demo vencida' })).toHaveFocus();
  const region = screen.getByRole('status');
  expect(region).toHaveAttribute('data-state', 'demo_expired');
  expect(region.querySelector('svg circle')).toBeInTheDocument();
  expect(screen.getByText('Las compras de invitados duran 30 minutos. Liberamos tus asientos.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Volver al plano' })).toHaveAttribute('href', `/events/${reservation.eventId}`);
});
