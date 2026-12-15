import type { Availability } from '@ticketera/contracts';
import styles from './AvailabilityChip.module.css';

const labels: Record<Availability, string> = {
  available: 'Disponible',
  few_left: 'Quedan pocos',
  sold_out: 'Agotado',
};

export function AvailabilityChip({ availability }: { availability: Availability | null }) {
  if (availability === null) {
    return null;
  }

  return <span className={styles.chip} data-availability={availability}>{labels[availability]}</span>;
}
