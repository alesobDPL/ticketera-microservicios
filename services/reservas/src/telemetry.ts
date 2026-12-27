import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createDemoTelemetry, type DemoTelemetry } from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import type { Logger } from 'pino';
import type {
  PostgresHealthIndicator,
  RedisHealthIndicator,
} from './health/health.controller';
import type { RabbitmqHealthIndicator } from './health/rabbitmq.indicator';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

interface ReservasTelemetryOptions {
  connection: AmqpConnectionManager | null;
  logger: Logger;
  postgres: PostgresHealthIndicator;
  redis: RedisHealthIndicator;
  rabbitmq: RabbitmqHealthIndicator;
}

export function createReservasTelemetry({
  connection,
  logger,
  postgres,
  redis,
  rabbitmq,
}: ReservasTelemetryOptions): DemoTelemetry &
  OnApplicationBootstrap &
  OnModuleDestroy {
  const telemetry = createDemoTelemetry({
    connection,
    service: 'reservas',
    instanceId: getInstanceId(),
    logger,
    heartbeat: {
      queue: 'reservas.events',
      // Las mismas dependencias de /health/ready.
      async read() {
        const results = await Promise.all([
          postgres.check(),
          redis.check(),
          rabbitmq.check(),
        ]);
        const up = results
          .flatMap((result) => Object.values(result))
          .every(({ status }) => status === 'up');
        return { health: up ? 'up' : 'degraded', breaker: null };
      },
    },
  });

  return {
    ...telemetry,
    onApplicationBootstrap: () => telemetry.start(),
    onModuleDestroy: () => telemetry.stop(),
  };
}
