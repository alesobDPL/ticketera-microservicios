import type { DemoBreaker } from '@ticketera/contracts';
import styles from './BreakerBadge.module.css';

const BREAKER_LABELS: Record<DemoBreaker, string> = {
  closed: 'Circuito cerrado',
  open: 'Circuito abierto',
  half_open: 'Circuito semiabierto',
};

function BreakerIcon({ breaker }: { breaker: DemoBreaker }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {breaker === 'closed' && <path d="M2 16h20M7 16v-4m10 4v-4M7 12h10" />}
      {breaker === 'open' && <path d="M2 16h5v-4l9-6m1 10h5m-5 0v-4" />}
      {breaker === 'half_open' && <path d="M2 16h5v-4l10-2m0 6h5m-5 0v-4" />}
    </svg>
  );
}

export function BreakerBadge({ breaker, instanceId }: { breaker: DemoBreaker; instanceId: string | null }) {
  return (
    <div className={styles.breaker} data-breaker={breaker}>
      <p className={styles.badge}>
        <BreakerIcon breaker={breaker} />
        <span>{BREAKER_LABELS[breaker]}</span>
        <span className={styles.instance}>{instanceId ? `pagos ${instanceId.slice(0, 6)}` : 'pagos'}</span>
      </p>
      {breaker === 'open' && (
        <p className={styles.note}>
          Protege la pasarela: por unos 15 s rechaza pagos al instante. Las fallas de la demo tienen su
          propio circuito y no frenan las compras normales.
        </p>
      )}
    </div>
  );
}
