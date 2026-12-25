import type { OnApplicationBootstrap, OnModuleDestroy, Provider } from '@nestjs/common';
import { createDemoTelemetry, type DemoTelemetry } from '@ticketera/messaging';
import { getInstanceId } from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { PinoLogger } from 'nestjs-pino';
import { PostgresHealthIndicator } from './health/postgres.indicator';
import { AMQP_CONNECTION, RabbitmqHealthIndicator } from './health/rabbitmq.indicator';

export const DEMO_TELEMETRY = Symbol('DEMO_TELEMETRY');

/** Emisor de trazas y latido de la consola de demo, atado al ciclo de vida de Nest. */
export const demoTelemetryProvider: Provider = {
  provide: DEMO_TELEMETRY,
  useFactory: (
    connection: AmqpConnectionManager,
    postgres: PostgresHealthIndicator,
    rabbitmq: RabbitmqHealthIndicator,
    logger: PinoLogger,
  ): DemoTelemetry & OnApplicationBootstrap & OnModuleDestroy => {
    const telemetry = createDemoTelemetry({
      connection,
      service: 'entradas-avisos',
      instanceId: getInstanceId(),
      logger,
      heartbeat: {
        queue: 'entradas-avisos.events',
        // Las mismas dependencias que comprueba /health/ready.
        async read() {
          const results = [await postgres.check(), rabbitmq.check()];
          const up = results.every((result) =>
            Object.values(result).every(({ status }) => status === 'up'));
          return { health: up ? 'up' : 'degraded', breaker: null };
        },
      },
    });
    return Object.assign(telemetry, {
      onApplicationBootstrap: () => telemetry.start(),
      onModuleDestroy: () => telemetry.stop(),
    });
  },
  inject: [AMQP_CONNECTION, PostgresHealthIndicator, RabbitmqHealthIndicator, PinoLogger],
};
