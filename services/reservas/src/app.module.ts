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
import { ReservationsController } from './reservations/reservations.controller';
import { ReservationsRepository } from './reservations/reservations.repository';
import { ReservationsService } from './reservations/reservations.service';
import { AvailabilityCache } from './seats/availability.cache';
import { SeatStatesController } from './seats/seat-states.controller';
import { SeatsRepository } from './seats/seats.repository';
import { ExpirySweeper } from './sweep/expiry.sweeper';

@Module({
  controllers: [HealthController, SeatStatesController, ReservationsController],
  providers: [
    PostgresHealthIndicator,
    RedisHealthIndicator,
    AvailabilityCache,
    SeatsRepository,
    ReservationsRepository,
    ReservationsService,
  ],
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
            debugPaths: [
              /^\/availability$/,
              /^\/events\/[^/]+\/seat-states$/,
              /^\/reservations\/active$/,
            ],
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
        {
          provide: ExpirySweeper,
          inject: [ReservasDatabase, REDIS, AvailabilityCache],
          useFactory: (
            db: ReservasDatabase,
            redis: ReservasRedis,
            availability: AvailabilityCache,
          ) => new ExpirySweeper(config, db, redis, availability),
        },
      ],
    };
  }
}
