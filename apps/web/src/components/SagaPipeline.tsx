import type { TraceStep } from '@ticketera/contracts';
import type { SagaStepView } from '../lib/saga';
import styles from './SagaPipeline.module.css';

const STEP_LABELS: Record<TraceStep, string> = {
  reservas: 'Reservas',
  pagos: 'Pagos',
  entradas: 'Entradas',
  avisos: 'Avisos',
};

export const TRACE_STATUS_LABELS: Record<Exclude<SagaStepView['status'], 'idle'>, string> = {
  started: 'En curso',
  ok: 'Listo',
  retry: 'Reintentando',
  failed: 'Falló',
};

type StepStatus = SagaStepView['status'] | 'skipped';

const STEP_STATUS_LABELS: Record<StepStatus, string> = {
  ...TRACE_STATUS_LABELS,
  idle: 'En espera',
  skipped: 'No se ejecuta',
};

function StepIcon({ status }: { status: StepStatus }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {status === 'idle' && <circle cx="12" cy="12" r="9" />}
      {status === 'skipped' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12h8" />
        </>
      )}
      {status === 'started' && (
        <>
          <path className={styles.spinner} d="M12 3a9 9 0 1 1-9 9" />
          <g className={styles.stillClock}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </g>
        </>
      )}
      {status === 'ok' && <path d="m4 12 5 5L20 6" />}
      {status === 'retry' && <path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5" />}
      {status === 'failed' && <path d="m6 6 12 12M18 6 6 18" />}
    </svg>
  );
}

export function SagaPipeline({ steps }: { steps: SagaStepView[] }) {
  const rejected = steps.some(({ step, status }) => step === 'reservas' && status === 'failed');

  return (
    <div className={styles.pipeline}>
      <ol className={styles.steps} aria-label="Saga">
        {steps.map(({ step, status, detail }) => {
          const shown: StepStatus = rejected && status === 'idle' ? 'skipped' : status;
          return (
            <li key={step} className={styles.step} data-status={shown}>
              <StepIcon status={shown} />
              <span className={styles.name}>{STEP_LABELS[step]}</span>
              <span className={styles.status}>{STEP_STATUS_LABELS[shown]}</span>
              {detail && <span className={styles.detail}>{detail}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
