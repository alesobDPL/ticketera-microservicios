import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import {
  createAmqpConnection,
  createDemoTelemetry,
} from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import type { Logger } from 'pino';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

export function createPasarelaTelemetry({
  rabbitmqUrl,
  logger,
}: {
  rabbitmqUrl: string | undefined;
  logger: Logger;
}): OnApplicationBootstrap & OnModuleDestroy {
  const connection = rabbitmqUrl
    ? createAmqpConnection({ url: rabbitmqUrl, logger })
    : null;
  const telemetry = createDemoTelemetry({
    connection,
    service: 'pasarela-simulada',
    instanceId: getInstanceId(),
    logger,
    heartbeat: {
      // Sin dependencias: si responde, está arriba.
      async read() {
        return { health: 'up', breaker: null };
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
