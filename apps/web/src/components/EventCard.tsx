import type { EventSummary } from '@ticketera/contracts';
import { formatClp, formatEventDate } from '../lib/format';
import { AvailabilityChip } from './AvailabilityChip';
import styles from './EventCard.module.css';

export function EventCard({
  event,
  variant,
}: {
  event: EventSummary;
  variant: 'featured' | 'default';
}) {
  const Heading = variant === 'featured' ? 'h1' : 'h3';

  return (
    <article className={styles.card} data-variant={variant}>
      <div className={styles.details}>
        <time className={styles.date} dateTime={event.startsAt}>
          {formatEventDate(event.startsAt)}
        </time>
        <Heading className={styles.title}>{event.name}</Heading>
        <p className={styles.venue}>{event.venue.name}, {event.venue.city}</p>
      </div>
      <div className={styles.footer}>
        <p className={styles.price}>{formatClp(event.priceClp)}</p>
        <AvailabilityChip availability={event.availability} />
      </div>
    </article>
  );
}
