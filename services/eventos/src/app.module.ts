import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import {
  createLoggerParams,
  createServiceMetrics,
  SERVICE_METRICS,
} from '@ticketera/observability';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { DestinationStream } from 'pino';
import { CatalogRepository } from './catalog/catalog.repository';
import { EventsController } from './catalog/events.controller';
import type { Config } from './config';
import { CatalogDatabase } from './db/database';
import {
  HealthController,
  PostgresHealthIndicator,
} from './health/health.controller';
import { createEventosTelemetry, DEMO_TELEMETRY } from './telemetry';

@Module({
  controllers: [EventsController, HealthController],
  providers: [CatalogRepository, PostgresHealthIndicator],
})
export class AppModule {
  static register(
    config: Config,
    destination?: DestinationStream,
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'eventos',
            correlation: 'propagate',
            level: config.LOG_LEVEL,
            destination,
          }),
        ),
      ],
      providers: [
        {
          provide: CatalogDatabase,
          useFactory: () => new CatalogDatabase(config.DATABASE_URL),
        },
        {
          provide: SERVICE_METRICS,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            createServiceMetrics({
              service: 'eventos',
              logger: logger.logger,
            }),
        },
        {
          provide: DEMO_TELEMETRY,
          inject: [PostgresHealthIndicator, PinoLogger],
          useFactory: (postgres: PostgresHealthIndicator, logger: PinoLogger) =>
            createEventosTelemetry({
              rabbitmqUrl: config.RABBITMQ_URL,
              postgres,
              logger: logger.logger,
            }),
        },
      ],
    };
  }
}
