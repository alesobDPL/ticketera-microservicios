import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import {
  createLoggerParams,
  createServiceMetrics,
  SERVICE_METRICS,
} from '@ticketera/observability';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import { ENTRADAS_CONFIG, type EntradasConfig } from './config';
import { EntradasDatabase } from './db/database';
import { HealthController } from './health/health.controller';
import { PostgresHealthIndicator } from './health/postgres.indicator';
import { MessagingModule } from './messaging/messaging.module';
import { NotificationsModule } from './notifications/notifications.module';
import { DEMO_TELEMETRY, demoTelemetryProvider } from './telemetry';
import { TicketsModule } from './tickets/tickets.module';

@Module({
  controllers: [HealthController],
  providers: [PostgresHealthIndicator],
})
export class AppModule {
  static register(config: EntradasConfig): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'entradas-avisos',
            correlation: 'propagate',
            level: config.LOG_LEVEL,
            debugPaths: [/^\/tickets$/, /^\/reservations\/[^/]+\/email$/],
          }),
        ),
        TicketsModule,
        MessagingModule,
        NotificationsModule,
      ],
      providers: [
        { provide: ENTRADAS_CONFIG, useValue: config },
        {
          provide: EntradasDatabase,
          useFactory: () => new EntradasDatabase(config.DATABASE_URL),
        },
        demoTelemetryProvider,
        {
          provide: SERVICE_METRICS,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            createServiceMetrics({
              service: 'entradas-avisos',
              logger: logger.logger,
            }),
        },
      ],
      exports: [
        ENTRADAS_CONFIG,
        EntradasDatabase,
        DEMO_TELEMETRY,
        SERVICE_METRICS,
      ],
    };
  }
}
