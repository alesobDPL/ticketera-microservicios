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
import { ChargesController } from './charges/charges.controller';
import { ChargesStore } from './charges/charges.store';
import type { PasarelaConfig } from './config';
import { HealthController } from './health/health.controller';
import { createPasarelaTelemetry, DEMO_TELEMETRY } from './telemetry';

@Module({
  controllers: [ChargesController, HealthController],
  providers: [ChargesStore],
})
export class AppModule {
  static register(
    config: PasarelaConfig,
    destination?: DestinationStream,
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'pasarela-simulada',
            correlation: 'propagate',
            level: config.LOG_LEVEL,
            destination,
          }),
        ),
      ],
      providers: [
        {
          provide: SERVICE_METRICS,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            createServiceMetrics({
              service: 'pasarela-simulada',
              logger: logger.logger,
            }),
        },
        {
          provide: DEMO_TELEMETRY,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            createPasarelaTelemetry({
              rabbitmqUrl: config.RABBITMQ_URL,
              logger: logger.logger,
            }),
        },
      ],
    };
  }
}
