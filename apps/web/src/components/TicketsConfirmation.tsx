'use client';

import type { EmailPreview as EmailPreviewData, Reservation, Ticket } from '@ticketera/contracts';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { fetchEmailPreview, fetchTickets } from '../lib/tickets';
import { usePolling } from '../lib/use-polling';
import { EmailPreview } from './EmailPreview';
import { Skeleton } from './Skeleton';
import { TicketCard } from './TicketCard';
import styles from './TicketsConfirmation.module.css';

const TICKET_SLOW_MS = 10_000;
const EMAIL_TIMEOUT_MS = 30_000;

export function TicketsConfirmation({ reservation }: { reservation: Reservation }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [slow, setSlow] = useState(false);
  const [email, setEmail] = useState<EmailPreviewData | null>(null);
  const [emailTimedOut, setEmailTimedOut] = useState(false);

  const seatCount = reservation.seats.length;
  const complete = tickets.length >= seatCount;
  const emailDone = email !== null && email.status !== 'PENDING';

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchTickets(reservation.id)
      .then((result) => { if (!cancelled) setTickets(result); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [reservation.id]);

  useEffect(() => {
    if (complete) return;
    const timer = window.setTimeout(() => setSlow(true), TICKET_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [complete]);

  const { failures } = usePolling(async () => {
    setTickets(await fetchTickets(reservation.id));
  }, { intervalMs: 1000, enabled: !complete });

  useEffect(() => {
    if (failures >= 2) setSlow(true);
  }, [failures]);

  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    fetchEmailPreview(reservation.id)
      .then((result) => { if (!cancelled) setEmail(result); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [complete]);

  useEffect(() => {
    if (!complete) return;
    const timer = window.setTimeout(() => setEmailTimedOut(true), EMAIL_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [complete]);

  usePolling(async () => {
    setEmail(await fetchEmailPreview(reservation.id));
  }, { intervalMs: 2000, enabled: complete && !emailDone && !emailTimedOut });

  return (
    <div className={styles.confirmation}>
      <div className={styles.region} role="status" aria-live="polite">
        <h2 ref={heading} className={styles.title} tabIndex={-1}>Pago aprobado</h2>
        <p>Tus asientos {reservation.seats.map(({ label }) => label).join(', ')} ya son tuyos.</p>
        <p>Código de compra: <code className={styles.code}>{reservation.id.slice(0, 8)}</code></p>
      </div>
      <Link className={styles.action} href="/">Volver a eventos</Link>
      {complete ? (
        <div className={styles.issued}>
          <div className={styles.grid}>
            {tickets.map((ticket) => <TicketCard key={ticket.id} ticket={ticket} />)}
          </div>
          <div className={styles.emailBlock}>
            <h3>Te enviamos un correo</h3>
            <EmailPreview email={email} />
          </div>
        </div>
      ) : (
        <div className={styles.pending}>
          <p>{slow ? 'Tus entradas llegarán en unos segundos' : 'Emitiendo entradas'}</p>
          <div className={styles.skeletons}>
            {Array.from({ length: seatCount }).map((_, index) => (
              <Skeleton key={index} variant="default" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
