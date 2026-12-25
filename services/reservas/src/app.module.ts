import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { createAmqpConnection, type DemoTelemetry } from '@ticketera/messaging';
import { createLoggerParams } from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { ReservasConfig } from './config';
import { ReservasDatabase } from './db/database';
import {
  HealthController,
  PostgresHealthIndicator,
  RedisHealthIndicator,
} from './health/health.controller';
import {
  AMQP_CONNECTION,
  RabbitmqHealthIndicator,
} from './health/rabbitmq.indicator';
import { MessagingRuntime } from './payments/messaging.module';
import { PaymentResultHandler } from './payments/payment-result.handler';
import { REDIS, ReservasRedis } from './redis';
import { ReservationsController } from './reservations/reservations.controller';
import { ReservationsRepository } from './reservations/reservations.repository';
import { ReservationsService } from './reservations/reservations.service';
import { AvailabilityCache } from './seats/availability.cache';
import { SeatStatesController } from './seats/seat-states.controller';
import { SeatsRepository } from './seats/seats.repository';
import { createReservasTelemetry, DEMO_TELEMETRY } from './telemetry';
import { DemoExpirySweeper } from './sweep/demo-expiry.sweeper';
import { ExpirySweeper } from './sweep/expiry.sweeper';

@Module({
  controllers: [HealthController, SeatStatesController, ReservationsController],
  providers: [
    PostgresHealthIndicator,
    RedisHealthIndicator,
    RabbitmqHealthIndicator,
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
              /^\/reservations\/[^/]+$/,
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
          provide: AMQP_CONNECTION,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            config.RABBITMQ_URL
              ? createAmqpConnection({
                  url: config.RABBITMQ_URL,
                  logger: logger.logger,
                })
              : null,
        },
        {
          provide: DEMO_TELEMETRY,
          inject: [
            AMQP_CONNECTION,
            PinoLogger,
            PostgresHealthIndicator,
            RedisHealthIndicator,
            RabbitmqHealthIndicator,
          ],
          useFactory: (
            connection: AmqpConnectionManager | null,
            logger: PinoLogger,
            postgres: PostgresHealthIndicator,
            redis: RedisHealthIndicator,
            rabbitmq: RabbitmqHealthIndicator,
          ) =>
            createReservasTelemetry({
              connection,
              logger: logger.logger,
              postgres,
              redis,
              rabbitmq,
            }),
        },
        {
          provide: PaymentResultHandler,
          inject: [
            ReservationsRepository,
            SeatsRepository,
            AvailabilityCache,
            PinoLogger,
            DEMO_TELEMETRY,
          ],
          useFactory: (
            reservations: ReservationsRepository,
            seats: SeatsRepository,
            availability: AvailabilityCache,
            logger: PinoLogger,
            telemetry: DemoTelemetry,
          ) =>
            new PaymentResultHandler(
              reservations,
              seats,
              availability,
              logger.logger,
              telemetry,
            ),
        },
        {
          provide: MessagingRuntime,
          inject: [
            ReservasDatabase,
            AMQP_CONNECTION,
            PaymentResultHandler,
            PinoLogger,
          ],
          useFactory: (
            db: ReservasDatabase,
            connection: AmqpConnectionManager | null,
            handler: PaymentResultHandler,
            logger: PinoLogger,
          ) =>
            new MessagingRuntime(
              config,
              db,
              connection,
              handler,
              logger.logger,
            ),
        },
        {
          provide: ExpirySweeper,
          inject: [ReservasDatabase, REDIS, AvailabilityCache, DEMO_TELEMETRY],
          useFactory: (
            db: ReservasDatabase,
            redis: ReservasRedis,
            availability: AvailabilityCache,
            telemetry: DemoTelemetry,
          ) => new ExpirySweeper(config, db, redis, availability, telemetry),
        },
        {
          provide: DemoExpirySweeper,
          inject: [ReservasDatabase, REDIS, AvailabilityCache, DEMO_TELEMETRY],
          useFactory: (
            db: ReservasDatabase,
            redis: ReservasRedis,
            availability: AvailabilityCache,
            telemetry: DemoTelemetry,
          ) =>
            new DemoExpirySweeper(config, db, redis, availability, telemetry),
        },
      ],
    };
  }
}
