import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import {
  createAmqpConnection,
  createDemoTelemetry,
} from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import type { Logger } from 'pino';
import type { PostgresHealthIndicator } from './health/health.controller';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

export function createEventosTelemetry({
  rabbitmqUrl,
  postgres,
  logger,
}: {
  rabbitmqUrl: string | undefined;
  postgres: PostgresHealthIndicator;
  logger: Logger;
}): OnApplicationBootstrap & OnModuleDestroy {
  const connection = rabbitmqUrl
    ? createAmqpConnection({ url: rabbitmqUrl, logger })
    : null;
  const telemetry = createDemoTelemetry({
    connection,
    service: 'eventos',
    instanceId: getInstanceId(),
    logger,
    heartbeat: {
      async read() {
        const database = await postgres.check();
        const up = database.postgres.status === 'up';
        return { health: up ? 'up' : 'degraded', breaker: null };
      },
    },
  });

  return {
    onApplicationBootstrap: () => telemetry.start(),
    async onModuleDestroy() {
      await telemetry.stop();
      await connection?.close();
    },
  };
}
