import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createDemoTelemetry, type DemoTelemetry } from '@ticketera/messaging';
import {
  createServiceMetrics,
  getInstanceId,
  type ServiceMetrics,
} from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import type { Logger } from 'pino';
import type { CircuitBreaker } from './charges/circuit-breaker';
import type { PostgresHealthIndicator } from './health/postgres.indicator';
import type { RabbitmqHealthIndicator } from './health/rabbitmq.indicator';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

const CIRCUIT_STATES = ['closed', 'open', 'half_open'] as const;

export function createPagosMetrics(
  breaker: CircuitBreaker,
  logger: Pick<Logger, 'warn'>,
): ServiceMetrics {
  const metrics = createServiceMetrics({ service: 'pagos', logger });
  metrics.gauge({
    name: 'ticketera_circuit_state',
    help: 'Estado del circuito hacia la pasarela: 1 en el actual',
    labelNames: ['state'],
    // `observedState` no gasta la prueba del estado semiabierto.
    read() {
      const current = breaker.observedState();
      return CIRCUIT_STATES.map((state) => ({
        labels: { state },
        value: state === current ? 1 : 0,
      }));
    },
  });
  return metrics;
}

export function createPagosTelemetry(options: {
  connection: AmqpConnectionManager;
  breaker: CircuitBreaker;
  postgres: PostgresHealthIndicator;
  rabbitmq: RabbitmqHealthIndicator;
  logger: Pick<Logger, 'warn' | 'debug'>;
}): DemoTelemetry {
  const { connection, breaker, postgres, rabbitmq, logger } = options;
  return createDemoTelemetry({
    connection,
    service: 'pagos',
    instanceId: getInstanceId(),
    logger,
    heartbeat: {
      queue: ['pagos.commands', 'pagos.demo'],
      async read() {
        const database = await postgres.check();
        const broker = rabbitmq.check();
        const up =
          database.postgres.status === 'up' && broker.rabbitmq.status === 'up';
        // El circuito se lee al final: pudo cambiar mientras respondía la salud.
        return {
          health: up ? 'up' : 'degraded',
          breaker: breaker.observedState(),
        };
      },
    },
  });
}

export class DemoTelemetryRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  constructor(private readonly telemetry: DemoTelemetry) {}

  onApplicationBootstrap(): void {
    this.telemetry.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.telemetry.stop();
  }
}
