import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createDemoTelemetry, type DemoTelemetry } from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import type { Logger } from 'pino';
import type { CircuitBreaker } from './charges/circuit-breaker';
import type { PostgresHealthIndicator } from './health/postgres.indicator';
import type { RabbitmqHealthIndicator } from './health/rabbitmq.indicator';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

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
      queue: 'pagos.commands',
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
