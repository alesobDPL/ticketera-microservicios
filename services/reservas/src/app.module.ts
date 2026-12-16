import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { createLoggerParams } from '@ticketera/observability';
import { LoggerModule } from 'nestjs-pino';
import type { ReservasConfig } from './config';
import { ReservasDatabase } from './db/database';
import {
  HealthController,
  PostgresHealthIndicator,
  RedisHealthIndicator,
} from './health/health.controller';
import { REDIS, ReservasRedis } from './redis';

@Module({
  controllers: [HealthController],
  providers: [PostgresHealthIndicator, RedisHealthIndicator],
})
export class AppModule {
  static register(config: ReservasConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'reservas',
            correlation: 'propagate',
            level: config.LOG_LEVEL,
            debugPaths: [/^\/availability$/, /^\/events\/[^/]+\/seat-states$/],
          }),
        ),
      ],
      providers: [
        {
          provide: ReservasDatabase,
          useFactory: () => new ReservasDatabase(config.DATABASE_URL),
        },
        {
          provide: REDIS,
          useFactory: () => new ReservasRedis(config.REDIS_URL),
        },
      ],
    };
  }
}
