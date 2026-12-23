'use client';

import type { Ticket } from '@ticketera/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { fetchTickets } from '../lib/tickets';
import { InlineError } from './InlineError';
import { Skeleton } from './Skeleton';
import { TicketCard } from './TicketCard';
import styles from './TicketList.module.css';

type TicketsState =
  | { status: 'loading' }
  | { status: 'loaded'; tickets: Ticket[] }
  | { status: 'error' };

function isUnauthorized(error: unknown) {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 401;
}

function groupByEvent(tickets: Ticket[]) {
  const sorted = [...tickets].sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  const groups: { event: Ticket['event']; tickets: Ticket[] }[] = [];

  for (const ticket of sorted) {
    const group = groups.find((candidate) => candidate.event.id === ticket.event.id);
    if (group) {
      group.tickets.push(ticket);
    } else {
      groups.push({ event: ticket.event, tickets: [ticket] });
    }
  }

  return groups;
}

export function TicketList() {
  const { push } = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [tickets, setTickets] = useState<TicketsState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    fetchTickets()
      .then((loaded) => {
        if (!controller.signal.aborted) setTickets({ status: 'loaded', tickets: loaded });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (isUnauthorized(error)) {
          push('/login?motivo=sesion&next=/tickets');
          return;
        }
        setTickets({ status: 'error' });
      });

    return () => controller.abort();
  }, [attempt, push]);

  function retry() {
    setTickets({ status: 'loading' });
    setAttempt((count) => count + 1);
  }

  if (tickets.status === 'loading') {
    return (
      <div className={styles.list}>
        <h1 className={styles.heading}>Mis entradas</h1>
        <div className={styles.skeletons} role="status" aria-busy="true" aria-label="Cargando tus entradas">
          <Skeleton variant="default" />
          <Skeleton variant="default" />
        </div>
      </div>
    );
  }

  if (tickets.status === 'error') {
    return (
      <div className={styles.list}>
        <h1 className={styles.heading}>Mis entradas</h1>
        <InlineError message="No pudimos cargar tus entradas. Prueba de nuevo." onRetry={retry} />
      </div>
    );
  }

  if (tickets.tickets.length === 0) {
    return (
      <div className={styles.list}>
        <h1 className={styles.heading}>Mis entradas</h1>
        <div className={styles.empty}>
          <p>Aún no tienes entradas</p>
          <Link href="/">Ver eventos</Link>
        </div>
      </div>
    );
  }

  const groups = groupByEvent(tickets.tickets);

  return (
    <div className={styles.list}>
      <h1 className={styles.heading}>Mis entradas</h1>
      {groups.map((group) => (
        <section key={group.event.id} className={styles.group} aria-labelledby={`event-${group.event.id}`}>
          <h2 className={styles.eventHeading} id={`event-${group.event.id}`}>{group.event.name}</h2>
          <div className={styles.grid}>
            {group.tickets.map((ticket) => <TicketCard key={ticket.id} ticket={ticket} />)}
          </div>
        </section>
      ))}
    </div>
  );
}
