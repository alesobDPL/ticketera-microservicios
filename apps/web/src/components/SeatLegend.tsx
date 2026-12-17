import { SeatMark, type SeatView } from './Seat';
import styles from './SeatLegend.module.css';

const labels: Record<SeatView, string> = {
  available: 'Disponible',
  selected: 'Tu selección',
  held: 'Retenido por otra persona',
  sold: 'Vendido',
  mine: 'Tu retención',
};

export function SeatLegend() {
  return (
    <ul className={styles.legend} aria-label="Leyenda del plano">
      {(Object.keys(labels) as SeatView[]).map((view) => (
        <li key={view} className={styles.item}>
          <SeatMark view={view} />
          <span>{labels[view]}</span>
        </li>
      ))}
    </ul>
  );
}
