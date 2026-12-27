'use client';

import { ApiErrorSchema, type DemoFault, type DemoFaultState } from '@ticketera/contracts';
import { useEffect, useId, useRef, useState } from 'react';
import { InlineError } from './InlineError';
import styles from './DemoActions.module.css';

type FaultMode = Exclude<DemoFault, 'none'>;
type Action = FaultMode | 'expire';
type Request = { action: 'expire' } | { action: FaultMode; mode: DemoFault };

const FAULTS: { mode: FaultMode; label: string }[] = [
  { mode: 'fail', label: 'Hacer fallar pagos' },
  { mode: 'slow', label: 'Lentitud' },
];

function errorMessage(error: unknown): string {
  const parsed = ApiErrorSchema.safeParse(error);
  if (!parsed.success) return 'No pudimos completar la solicitud. Prueba de nuevo.';
  const { message, retryAfterSeconds } = parsed.data.error;
  const limited = (error as { status?: number }).status === 429 && retryAfterSeconds !== undefined;
  return limited ? `Demasiados intentos. Prueba de nuevo en ${retryAfterSeconds} s` : message;
}

/** Segundos que le quedan a la falla, contados en local desde lo que informó el servidor. */
function useCountdown(fault: DemoFaultState): number {
  const [timer, setTimer] = useState({ fault, remaining: fault.secondsLeft });
  if (timer.fault !== fault) setTimer({ fault, remaining: fault.secondsLeft });

  useEffect(() => {
    if (fault.secondsLeft === 0) return;
    const deadline = performance.now() + fault.secondsLeft * 1_000;
    let timeout: number | undefined;

    function tick() {
      const milliseconds = deadline - performance.now();
      const remaining = Math.max(0, Math.ceil(milliseconds / 1_000));
      setTimer({ fault, remaining });
      if (remaining > 0) timeout = window.setTimeout(tick, Math.ceil(milliseconds - (remaining - 1) * 1_000));
    }

    tick();
    return () => window.clearTimeout(timeout);
  }, [fault]);

  return timer.fault === fault ? timer.remaining : fault.secondsLeft;
}

function ActionIcon({ action }: { action: Action }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {action === 'fail' && <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />}
      {action === 'slow' && <path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9m8-18c0 5-8 5-8 9s8 4 8 9" />}
      {action === 'expire' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      )}
    </svg>
  );
}

export function DemoActions({
  fault, disabled, canExpire, onFault, onExpire,
}: {
  fault: DemoFaultState;
  disabled: boolean;
  canExpire: boolean;
  onFault: (mode: DemoFault) => Promise<void>;
  onExpire: () => Promise<void>;
}) {
  const remaining = useCountdown(fault);
  const activeMode = remaining > 0 ? fault.mode : 'none';
  const [pending, setPending] = useState<Action | null>(null);
  const [failure, setFailure] = useState<{ request: Request; message: string } | null>(null);
  // El ref bloquea el segundo clic antes de que React vuelva a pintar.
  const busy = useRef(false);
  const id = useId();
  const countdownId = `${id}-countdown`;
  const hintId = `${id}-hint`;

  async function send(request: Request) {
    if (busy.current) return;
    busy.current = true;
    setPending(request.action);
    setFailure(null);
    try {
      await (request.action === 'expire' ? onExpire() : onFault(request.mode));
    } catch (error) {
      setFailure({ request, message: errorMessage(error) });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  const retry = failure && (failure.request.action !== 'expire' || canExpire)
    ? () => void send(failure.request)
    : undefined;

  return (
    <div className={styles.actions}>
      <div className={styles.buttons}>
        {FAULTS.map(({ mode, label }) => {
          const active = activeMode === mode;
          return (
            <div key={mode} className={styles.action}>
              <button type="button" className={`${styles.button} ${styles[mode]}`} disabled={disabled}
                aria-pressed={active} aria-busy={pending === mode}
                aria-describedby={active ? countdownId : undefined}
                onClick={() => void send({ action: mode, mode: active ? 'none' : mode })}>
                <ActionIcon action={mode} />
                {label}
              </button>
              {active && (
                <span id={countdownId} className={`${styles.countdown} ${styles[mode]}`}>
                  {`Activa · ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`}
                </span>
              )}
            </div>
          );
        })}
        <div className={styles.action}>
          <button type="button" className={`${styles.button} ${styles.expire}`} disabled={disabled || !canExpire}
            aria-busy={pending === 'expire'} aria-describedby={canExpire ? undefined : hintId}
            onClick={() => void send({ action: 'expire' })}>
            <ActionIcon action="expire" />
            Vencer reserva ya
          </button>
          {!canExpire && <span id={hintId} className={styles.hint}>Retén asientos para poder vencerlos</span>}
        </div>
      </div>
      {failure && !disabled && (
        <div className={styles.error}>
          <InlineError message={failure.message} onRetry={retry} />
        </div>
      )}
    </div>
  );
}
