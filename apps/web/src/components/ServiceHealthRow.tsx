import type {
  DemoHealth, DemoRabbitMqStatus, DemoServiceStatus, ServiceName,
} from '@ticketera/contracts';
import styles from './ServiceHealthRow.module.css';

const SERVICE_ORDER: ServiceName[] = [
  'gateway', 'eventos', 'reservas', 'pagos', 'entradas-avisos', 'pasarela-simulada',
];

export function serviceLabel(service: ServiceName): string {
  return service === 'pasarela-simulada' ? 'pasarela' : service;
}

const HEALTH_LABELS: Record<DemoHealth, string> = {
  up: 'Activo',
  degraded: 'Con problemas',
  down: 'Caído',
  unknown: 'Sin datos',
};

const HEALTH_RANK: DemoHealth[] = ['up', 'degraded', 'down', 'unknown'];

type Row = { key: string; label: string; health: DemoHealth; queueDepth: number | null };

function serviceRows(services: DemoServiceStatus[], name: ServiceName): Row[] {
  const matches = services.filter(({ service }) => service === name);
  const label = serviceLabel(name);
  if (matches.length === 0) return [{ key: name, label, health: 'unknown', queueDepth: null }];

  // Solo `pagos` se muestra por réplica. En los demás, una instancia recién recreada convive
  // un rato con la anterior: basta con que una viva para que el servicio esté arriba.
  if (name !== 'pagos') {
    const best = matches.reduce((current, next) => (
      HEALTH_RANK.indexOf(next.health) < HEALTH_RANK.indexOf(current.health) ? next : current
    ));
    return [{ key: name, label, health: best.health, queueDepth: null }];
  }

  return [...matches]
    .sort((a, b) => (a.instanceId ?? '').localeCompare(b.instanceId ?? ''))
    .map(({ instanceId, health }) => ({
      key: `${name}-${instanceId}`,
      label: instanceId ? `${label} ${instanceId.slice(0, 6)}` : label,
      health,
      queueDepth: null,
    }));
}

function HealthIcon({ health }: { health: DemoHealth }) {
  return (
    <svg className={styles.icon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {health === 'up' && <path d="m4 12 5 5L20 6" />}
      {health === 'degraded' && <path d="M12 3 2 20h20L12 3zm0 7v4m0 3h.01" />}
      {health === 'down' && <path d="m6 6 12 12M18 6 6 18" />}
      {health === 'unknown' && <path d="M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .9-1 1.7v.5m0 4h.01" />}
    </svg>
  );
}

export function ServiceHealthRow({
  services, rabbitmq,
}: { services: DemoServiceStatus[]; rabbitmq: DemoRabbitMqStatus }) {
  const rows: Row[] = [
    ...SERVICE_ORDER.flatMap((name) => serviceRows(services, name)),
    { key: 'rabbitmq', label: 'rabbitmq', health: rabbitmq.health, queueDepth: rabbitmq.queueDepth },
  ];

  return (
    <ul className={styles.services} aria-label="Servicios">
      {rows.map(({ key, label, health, queueDepth }) => (
        <li key={key} className={styles.service} data-health={health}>
          <HealthIcon health={health} />
          <span className={styles.name}>{label}</span>
          <span className={styles.health}>{HEALTH_LABELS[health]}</span>
          {queueDepth !== null && <span className={styles.queue}>{`${queueDepth} en cola`}</span>}
        </li>
      ))}
    </ul>
  );
}
