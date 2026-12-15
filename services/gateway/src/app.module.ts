import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { createLoggerParams } from '@ticketera/observability';
import { LoggerModule } from 'nestjs-pino';
import { EventosClient } from './catalog/eventos.client';
import { EventsController } from './catalog/events.controller';
import { GATEWAY_CONFIG, type GatewayConfig } from './config';
import { HealthController } from './health/health.controller';
import { PostgresIndicator } from './health/postgres.indicator';
import { RedisIndicator } from './health/redis.indicator';

@Module({
  controllers: [EventsController, HealthController],
  providers: [EventosClient, PostgresIndicator, RedisIndicator],
})
export class AppModule {
  static register(config: GatewayConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'gateway',
            correlation: 'origin',
            level: config.LOG_LEVEL,
          }),
        ),
      ],
      providers: [{ provide: GATEWAY_CONFIG, useValue: config }],
    };
  }
}
