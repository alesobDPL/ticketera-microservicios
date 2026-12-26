'use client';

import type { Reservation } from '@ticketera/contracts';
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import styles from './PaymentStatus.module.css';

type Status =
  | 'processing'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'expired_refunding'
  | 'expired_refunded'
  | 'demo_expired'
  | 'inactive'
  | 'missing';

function paymentStatus(reservation: Reservation | null): Status {
  if (!reservation) return 'missing';
  if (reservation.status === 'PAYMENT_PENDING') return 'processing';
  if (reservation.status === 'CONFIRMED') return 'approved';
  if (reservation.status === 'DEMO_EXPIRED') return 'demo_expired';
  if (reservation.status === 'CANCELLED' && reservation.statusReason === 'payment_rejected') return 'rejected';
  if (reservation.status === 'EXPIRED' && reservation.statusReason === 'payment_expired') {
    if (reservation.refundStatus === 'requested') return 'expired_refunding';
    if (reservation.refundStatus === 'done') return 'expired_refunded';
    return 'expired';
  }
  return 'inactive';
}

const titles: Record<Status, string> = {
  processing: 'Procesando pago',
  approved: 'Pago aprobado',
  rejected: 'El pago fue rechazado',
  expired: 'Se acabó el plazo de pago',
  expired_refunding: 'Se acabó el plazo de pago',
  expired_refunded: 'Venció; el cobro fue reembolsado',
  demo_expired: 'Demo vencida',
  inactive: 'Esta reserva ya no está activa',
  missing: 'No encontramos esta compra',
};

const clockStatuses = [
  'processing', 'expired', 'expired_refunding', 'expired_refunded', 'demo_expired', 'inactive',
] as const;

function StatusIcon({ status }: { status: Exclude<Status, 'missing'> }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {status === 'processing' && <path className={styles.spinner} d="M12 2a10 10 0 1 1-10 10" />}
      {(clockStatuses as readonly Status[]).includes(status) && (
        <g className={status === 'processing' ? styles.processingClock : undefined}>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 6v6l4 2" />
        </g>
      )}
      {status === 'approved' && <path d="m4 12 5 5L20 6" />}
      {status === 'rejected' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="m8 8 8 8m0-8-8 8" />
        </>
      )}
    </svg>
  );
}

export function PaymentStatus({
  reservation, delayed, step,
}: {
  reservation: Reservation | null;
  delayed: boolean;
  /** Último paso informado por el modo demo; solo se muestra en "Procesando". */
  step?: string | null;
}) {
  const status = paymentStatus(reservation);
  const region = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<Status>(status);
  const backToEvents = status === 'approved' || status === 'missing';
  const Heading = status === 'missing' ? 'h1' : 'h2';

  useEffect(() => {
    if (status !== 'processing') {
      if (previous.current === 'processing') region.current?.setAttribute('data-transition', 'true');
      heading.current?.focus();
    }
    previous.current = status;
  }, [status]);

  return (
    <div className={styles.status}>
      <div ref={region} className={styles.region} role="status" aria-live="polite" data-state={status}>
        {status !== 'missing' && <StatusIcon status={status} />}
        <Heading ref={heading} className={styles.title} tabIndex={status === 'processing' ? undefined : -1}>
          {titles[status]}
        </Heading>
        {status === 'processing' && (
          <>
            <p>Esto suele tardar unos segundos. No cierres ni pagues de nuevo.</p>
            {step && <p className={styles.step}>Paso actual: {step}</p>}
            {delayed && <p className={styles.delayed}>Está tardando más de lo normal. Seguimos intentando.</p>}
          </>
        )}
        {status === 'approved' && reservation && (
          <>
            <p>Tus asientos {reservation.seats.map(({ label }) => label).join(', ')} ya son tuyos.</p>
            <p>Código de compra: <code className={styles.code}>{reservation.id.slice(0, 8)}</code></p>
          </>
        )}
        {status === 'rejected' && <p>No se cobró nada y liberamos tus asientos.</p>}
        {status === 'expired' && <p>Liberamos tus asientos.</p>}
        {status === 'expired_refunding' && <p>El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro.</p>}
        {status === 'expired_refunded' && <p>El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro.</p>}
        {status === 'demo_expired' && <p>Las compras de invitados duran 30 minutos. Liberamos tus asientos.</p>}
      </div>
      {status !== 'processing' && (
        <Link className={styles.action} href={backToEvents ? '/' : `/events/${reservation?.eventId}`}>
          {backToEvents ? 'Volver a eventos' : 'Volver al plano'}
        </Link>
      )}
    </div>
  );
}
