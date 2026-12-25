'use client';

import { buildSaga } from '../lib/saga';
import { BreakerBadge } from './BreakerBadge';
import { DemoActions } from './DemoActions';
import { useDemoMode } from './DemoModeProvider';
import { LiveLog } from './LiveLog';
import { SagaPipeline } from './SagaPipeline';
import { ServiceHealthRow } from './ServiceHealthRow';
import styles from './DemoConsole.module.css';

export function DemoConsole() {
  const {
    hasSession, connection, state, traces, fault, setFault, activeReservation, expireActive,
  } = useDemoMode();

  const notice = !hasSession ? 'Entra como demo para conectar la consola'
    : connection === 'connecting' ? 'Conectando'
      : connection === 'disconnected' ? 'Consola desconectada, reintentando'
        : null;
  const breakers = (state?.services ?? []).filter(({ service, breaker }) => service === 'pagos' && breaker);
  const canExpire = activeReservation?.status === 'HELD' || activeReservation?.status === 'PAYMENT_PENDING';

  return (
    <section className={styles.console} aria-label="Consola demo">
      <div className={styles.notice} role="status" data-state={hasSession ? connection : 'no-session'}>
        {notice}
      </div>

      {hasSession && traces.length > 0 && (
        <div className={styles.block}>
          <h3 className={styles.title}>Saga</h3>
          <SagaPipeline steps={buildSaga(traces).steps} />
        </div>
      )}
      {hasSession && traces.length === 0 && connection !== 'connecting' && (
        <p className={styles.empty}>Haz una compra para ver la saga</p>
      )}

      {hasSession && state && (
        <div className={styles.block}>
          <h3 className={styles.title}>Servicios</h3>
          <ServiceHealthRow services={state.services} rabbitmq={state.rabbitmq} />
          {breakers.map(({ instanceId, breaker }) => (
            breaker && <BreakerBadge key={instanceId ?? 'pagos'} breaker={breaker} instanceId={instanceId} />
          ))}
        </div>
      )}

      {hasSession && traces.length > 0 && <LiveLog traces={traces} />}

      <DemoActions fault={fault} disabled={!hasSession} canExpire={canExpire}
        onFault={setFault} onExpire={expireActive} />
    </section>
  );
}
