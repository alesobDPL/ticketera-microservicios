import 'reflect-metadata';
import {
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import {
  createAmqpConnection,
  startMessaging,
  type MessagingHandle,
} from '@ticketera/messaging';
import { createLoggerParams } from '@ticketera/observability';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { Logger } from 'pino';
import type { PagosConfig } from './config';
import { PagosDatabase } from './db/database';
import { ChargeExecutor } from './charges/charge.executor';
import { ChargeHandler } from './charges/charge.handler';
import type { ChargeResult } from './charges/charges.repository';
import { ChargesRepository } from './charges/charges.repository';
import { CircuitBreaker } from './charges/circuit-breaker';
import { PasarelaClient } from './charges/pasarela.client';
import { HealthController } from './health/health.controller';
import { PostgresHealthIndicator } from './health/postgres.indicator';
import {
  AMQP_CONNECTION,
  RabbitmqHealthIndicator,
} from './health/rabbitmq.indicator';
import { RefundHandler, type RefundResult } from './refunds/refund.handler';
import { RefundsRepository } from './refunds/refunds.repository';
import { PendingReconciler } from './reconcile/pending.reconciler';

export const CIRCUIT_BREAKER = Symbol('CIRCUIT_BREAKER');

class MessagingRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private messaging?: MessagingHandle;

  constructor(
    private readonly config: PagosConfig,
    private readonly db: PagosDatabase,
    private readonly connection: ReturnType<typeof createAmqpConnection>,
    private readonly chargeHandler: ChargeHandler,
    private readonly refundHandler: RefundHandler,
    private readonly logger: Logger,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.messaging = await startMessaging({
      db: this.db,
      connection: this.connection,
      logger: this.logger,
      relay: {
        enabled: this.config.OUTBOX_RELAY_ENABLED,
        intervalMs: this.config.OUTBOX_RELAY_INTERVAL_MS,
        maxAttempts: this.config.OUTBOX_MAX_ATTEMPTS,
      },
      consumers: [
        {
          kind: 'two-phase',
          queue: {
            service: 'pagos',
            queue: 'commands',
            bindings: [
              MESSAGE_TYPES.PAYMENTS_CHARGE,
              MESSAGE_TYPES.PAYMENTS_REFUND,
            ],
            prefetch: 1,
          },
          begin: (envelope) =>
            envelope.type === MESSAGE_TYPES.PAYMENTS_REFUND
              ? this.refundHandler.begin(envelope)
              : this.chargeHandler.begin(envelope),
          finish: (trx, envelope, result) =>
            envelope.type === MESSAGE_TYPES.PAYMENTS_REFUND
              ? this.refundHandler.finish(trx, envelope, result as RefundResult)
              : this.chargeHandler.finish(trx, envelope, result as ChargeResult),
        },
      ],
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.messaging) {
      await this.messaging.stop();
    } else {
      // La conexión se crea antes de las migraciones de arranque.
      await this.connection.close();
    }
  }
}

class ReconcilerRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly config: PagosConfig,
    private readonly reconciler: PendingReconciler,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.PENDING_RECONCILE_ENABLED) {
      this.reconciler.start();
    }
  }

  onModuleDestroy(): void {
    this.reconciler.stop();
  }
}

@Module({
  controllers: [HealthController],
  providers: [
    PostgresHealthIndicator,
    RabbitmqHealthIndicator,
    ChargesRepository,
    RefundsRepository,
  ],
})
export class AppModule {
  static register(config: PagosConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        TerminusModule,
        LoggerModule.forRoot(
          createLoggerParams({
            service: 'pagos',
            correlation: 'propagate',
            level: config.LOG_LEVEL,
          }),
        ),
      ],
      providers: [
        {
          provide: PagosDatabase,
          useFactory: () => new PagosDatabase(config.DATABASE_URL),
        },
        {
          provide: AMQP_CONNECTION,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            createAmqpConnection({
              url: config.RABBITMQ_URL,
              logger: logger.logger,
            }),
        },
        {
          provide: PasarelaClient,
          useFactory: () => new PasarelaClient(config),
        },
        {
          provide: CIRCUIT_BREAKER,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger) =>
            new CircuitBreaker({
              failureThreshold: config.CIRCUIT_FAILURE_THRESHOLD,
              windowMs: config.CIRCUIT_WINDOW_MS,
              openMs: config.CIRCUIT_OPEN_MS,
              logger: logger.logger,
            }),
        },
        {
          provide: ChargeExecutor,
          inject: [ChargesRepository, PasarelaClient, CIRCUIT_BREAKER, PinoLogger],
          useFactory: (
            charges: ChargesRepository,
            pasarela: PasarelaClient,
            breaker: CircuitBreaker,
            logger: PinoLogger,
          ) =>
            new ChargeExecutor(
              charges,
              pasarela,
              breaker,
              logger.logger,
              config.CHARGE_RETRY_BASE_DELAY_MS,
            ),
        },
        {
          provide: ChargeHandler,
          inject: [ChargesRepository, ChargeExecutor, PinoLogger],
          useFactory: (
            charges: ChargesRepository,
            executor: ChargeExecutor,
            logger: PinoLogger,
          ) => new ChargeHandler(charges, executor, logger.logger),
        },
        {
          provide: RefundHandler,
          inject: [
            ChargesRepository,
            RefundsRepository,
            PasarelaClient,
            PinoLogger,
            PagosDatabase,
          ],
          useFactory: (
            charges: ChargesRepository,
            refunds: RefundsRepository,
            pasarela: PasarelaClient,
            logger: PinoLogger,
            db: PagosDatabase,
          ) =>
            new RefundHandler(
              charges,
              refunds,
              pasarela,
              logger.logger,
              config.CHARGE_RETRY_BASE_DELAY_MS,
              undefined,
              db,
            ),
        },
        {
          provide: PendingReconciler,
          inject: [
            ChargesRepository,
            RefundsRepository,
            ChargeExecutor,
            RefundHandler,
            PagosDatabase,
            PinoLogger,
          ],
          useFactory: (
            charges: ChargesRepository,
            refunds: RefundsRepository,
            executor: ChargeExecutor,
            refundHandler: RefundHandler,
            db: PagosDatabase,
            logger: PinoLogger,
          ) =>
            new PendingReconciler({
              charges,
              refunds,
              executor,
              refundHandler,
              db,
              logger: logger.logger,
              intervalMs: config.PENDING_RECONCILE_INTERVAL_MS,
              staleAfterMs: config.PENDING_STALE_AFTER_MS,
            }),
        },
        {
          provide: ReconcilerRuntime,
          inject: [PendingReconciler],
          useFactory: (reconciler: PendingReconciler) =>
            new ReconcilerRuntime(config, reconciler),
        },
        {
          provide: MessagingRuntime,
          inject: [
            PagosDatabase,
            AMQP_CONNECTION,
            ChargeHandler,
            RefundHandler,
            PinoLogger,
          ],
          useFactory: (
            db: PagosDatabase,
            connection: ReturnType<typeof createAmqpConnection>,
            chargeHandler: ChargeHandler,
            refundHandler: RefundHandler,
            logger: PinoLogger,
          ) =>
            new MessagingRuntime(
              config,
              db,
              connection,
              chargeHandler,
              refundHandler,
              logger.logger,
            ),
        },
      ],
    };
  }
}
