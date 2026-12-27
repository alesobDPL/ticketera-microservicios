'use client';

import { ApiErrorSchema, type EventSummary, type Reservation } from '@ticketera/contracts';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatClp, formatEventDate } from '../lib/format';
import { fetchEvent, fetchReservation } from '../lib/reservations';
import { currentPaymentStep } from '../lib/saga';
import { usePolling } from '../lib/use-polling';
import { useDemoMode } from './DemoModeProvider';
import { InlineError } from './InlineError';
import { PaymentStatus } from './PaymentStatus';
import { Skeleton } from './Skeleton';
import { TicketsConfirmation } from './TicketsConfirmation';
import styles from './PaymentPage.module.css';

type PaymentData =
  | { reservation: Reservation; event: EventSummary }
  | { reservation: null; event: null };

// Un pago tardío puede llegar y resolverse (incluido su reembolso) hasta este tiempo después
// de que la reserva venció, así que el sondeo sigue activo durante esa ventana (decisión 17, F4).
const LATE_PAYMENT_WATCH_MS = 60_000;

async function readPayment(id: string, event?: EventSummary | null): Promise<PaymentData> {
  const reservation = await fetchReservation(id);
  if (!reservation) return { reservation: null, event: null };
  const details = event?.id === reservation.eventId ? event : await fetchEvent(reservation.eventId);
  return { reservation, event: details };
}

function isUnauthorized(error: unknown) {
  if (typeof error === 'object' && error !== null && 'status' in error) return error.status === 401;
  const parsed = ApiErrorSchema.safeParse(error);
  return parsed.success && parsed.data.error.code === 'unauthorized';
}

export function PaymentPage({ reservationId }: { reservationId: string }) {
  const { push } = useRouter();
  const { active: demoActive, traces, setActiveReservation } = useDemoMode();
  const next = `/reservations/${encodeURIComponent(encodeURIComponent(reservationId))}`;
  const [payment, setPayment] = useState<PaymentData>();
  const [initialComplete, setInitialComplete] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [delayed, setDelayed] = useState(false);
  const redirected = useRef(false);
  const reservation = payment?.reservation;
  const processing = reservation?.status === 'PAYMENT_PENDING';
  const awaitingLatePayment = Boolean(
    reservation
    && reservation.status === 'EXPIRED'
    && reservation.statusReason === 'payment_expired'
    && reservation.refundStatus !== 'done'
    && Date.now() < new Date(reservation.expiresAt).getTime() + LATE_PAYMENT_WATCH_MS,
  );

  const activeReservation = reservation?.status === 'HELD' || processing ? reservation : null;
  // SSE es solo para la consola: sin modo demo, "Procesando" no muestra el paso.
  const step = demoActive && processing ? currentPaymentStep(traces, reservation.id) : null;

  useEffect(() => { setActiveReservation(activeReservation ?? null); }, [activeReservation, setActiveReservation]);
  useEffect(() => () => setActiveReservation(null), [setActiveReservation]);

  const redirectIfUnauthorized = useCallback((error: unknown) => {
    if (!isUnauthorized(error)) return false;
    if (!redirected.current) {
      redirected.current = true;
      setRedirecting(true);
      push(`/login?motivo=sesion&next=${next}`);
    }
    return true;
  }, [next, push]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const result = await readPayment(reservationId);
        if (!cancelled) setPayment(result);
      } catch (error) {
        if (!cancelled) redirectIfUnauthorized(error);
      } finally {
        if (!cancelled) setInitialComplete(true);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [reservationId, redirectIfUnauthorized]);

  const { failures } = usePolling(async () => {
    try {
      setPayment(await readPayment(reservationId, payment?.event));
    } catch (error) {
      if (!redirectIfUnauthorized(error)) throw error;
    }
  }, {
    intervalMs: 1000,
    enabled: initialComplete && !redirecting && (payment === undefined || processing || awaitingLatePayment),
  });

  useEffect(() => {
    if (!processing) return;
    const timer = window.setTimeout(() => setDelayed(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [processing]);

  const connection = failures >= 2 && <InlineError message="Sin conexión. Reintentando…" />;
  const confirmed = payment?.reservation?.status === 'CONFIRMED';
  const mainClassName = confirmed ? `${styles.main} ${styles.wide}` : styles.main;

  return (
    <main className={mainClassName} aria-busy={!payment}>
      {payment === undefined ? (
        <>
          <Skeleton variant="default" />
          {connection}
        </>
      ) : (
        <article className={styles.card}>
          {payment.event && (
            <header className={styles.header}>
              <h1>{payment.event.name}</h1>
              <p>{formatEventDate(payment.event.startsAt)}</p>
            </header>
          )}
          {payment.reservation?.status === 'CONFIRMED' ? (
            <TicketsConfirmation reservation={payment.reservation} />
          ) : (
            <PaymentStatus reservation={payment.reservation} delayed={processing && delayed} step={step} />
          )}
          {connection}
          {payment.reservation && payment.reservation.status !== 'CONFIRMED' && (
            <section className={styles.summary} aria-label="Resumen de compra">
              <dl>
                <div>
                  <dt>Asientos</dt>
                  <dd>{payment.reservation.seats.map(({ label }) => label).join(', ')}</dd>
                </div>
                <div>
                  <dt>Total</dt>
                  <dd>{formatClp(payment.reservation.totalClp)}</dd>
                </div>
              </dl>
            </section>
          )}
        </article>
      )}
    </main>
  );
}
