'use client';

import type { EventSummary } from '@ticketera/contracts';
import { useEffect, useState } from 'react';
import { fetchEvents } from '../lib/api';
import { EventCard } from './EventCard';
import { InlineError } from './InlineError';
import { Skeleton } from './Skeleton';
import styles from './EventList.module.css';

type CatalogState =
  | { status: 'loading' }
  | { status: 'loaded'; events: EventSummary[] }
  | { status: 'error' };

export function EventList() {
  const [attempt, setAttempt] = useState(0);
  const [catalog, setCatalog] = useState<CatalogState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    fetchEvents(controller.signal)
      .then((events) => {
        if (!controller.signal.aborted) {
          setCatalog({ status: 'loaded', events });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCatalog({ status: 'error' });
        }
      });

    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setCatalog({ status: 'loading' });
    setAttempt((count) => count + 1);
  }

  if (catalog.status === 'loading') {
    return (
      <div className={styles.catalog} role="status" aria-busy="true" aria-label="Cargando eventos">
        <Skeleton variant="featured" />
        <div className={styles.grid}>
          <Skeleton variant="default" />
          <Skeleton variant="default" />
          <Skeleton variant="default" />
        </div>
      </div>
    );
  }

  if (catalog.status === 'error') {
    return <div className={styles.catalog}><InlineError onRetry={retry} /></div>;
  }

  const { events } = catalog;
  if (events.length === 0) {
    return (
      <div className={styles.catalog}>
        <h1 className={styles.empty}>No hay eventos a la venta</h1>
      </div>
    );
  }

  const featured = events.find((event) => event.featured) ?? events[0];
  const upcoming = events.filter((event) => event !== featured);

  return (
    <div className={styles.catalog}>
      <EventCard event={featured} variant="featured" />
      {upcoming.length > 0 && (
        <section className={styles.upcoming} aria-labelledby="upcoming-events">
          <h2 className={styles.heading} id="upcoming-events">Próximos eventos</h2>
          <div className={styles.grid}>
            {upcoming.map((event) => <EventCard key={event.id} event={event} variant="default" />)}
          </div>
        </section>
      )}
    </div>
  );
}
