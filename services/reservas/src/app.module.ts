import 'reflect-metadata';
import { Module, type DynamicModule } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { createAmqpConnection, type DemoTelemetry } from '@ticketera/messaging';
import {
  createLoggerParams,
  createServiceMetrics,
  SERVICE_METRICS,
  type ServiceMetrics,
} from '@ticketera/observability';
import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { Logger } from 'pino';
import { RESERVAS_CONFIG, type ReservasConfig } from './config';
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

function createReservasMetrics(
  db: ReservasDatabase,
  logger: Logger,
): ServiceMetrics {
  const metrics = createServiceMetrics({ service: 'reservas', logger });
  metrics.gauge({
    name: 'ticketera_active_holds',
    help: 'Retenciones activas, por estado',
    labelNames: ['status'],
    // Se lee de la base: el barrido, los reinicios y las réplicas desviarían un contador.
    async read() {
      const statuses = ['HELD', 'PAYMENT_PENDING'] as const;
      const rows = await db
        .selectFrom('reservations')
        .select(['status', (eb) => eb.fn.countAll<string>().as('count')])
        .where('status', 'in', statuses)
        .groupBy('status')
        .execute();
      return statuses.map((status) => ({
        labels: { status },
        value: Number(rows.find((row) => row.status === status)?.count ?? 0),
      }));
    },
  });
  return metrics;
}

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
        { provide: RESERVAS_CONFIG, useValue: config },
        {
          provide: ReservasDatabase,
          useFactory: () => new ReservasDatabase(config.DATABASE_URL),
        },
        {
          provide: REDIS,
          useFactory: () => new ReservasRedis(config.REDIS_URL),
        },
        {
          provide: SERVICE_METRICS,
          inject: [ReservasDatabase, PinoLogger],
          useFactory: (db: ReservasDatabase, logger: PinoLogger) =>
            createReservasMetrics(db, logger.logger),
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
            SERVICE_METRICS,
          ],
          useFactory: (
            db: ReservasDatabase,
            connection: AmqpConnectionManager | null,
            handler: PaymentResultHandler,
            logger: PinoLogger,
            metrics: ServiceMetrics,
          ) =>
            new MessagingRuntime(
              config,
              db,
              connection,
              handler,
              logger.logger,
              metrics,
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
