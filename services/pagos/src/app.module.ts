import 'reflect-metadata';
import {
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import {
  MESSAGE_TYPES,
  PAYMENTS_CHARGE_DEMO_ROUTING_KEY,
} from '@ticketera/contracts';
import {
  createAmqpConnection,
  startMessaging,
  type ConsumerSpec,
  type DemoTelemetry,
  type MessagingHandle,
} from '@ticketera/messaging';
import {
  createLoggerParams,
  SERVICE_METRICS,
  type ServiceMetrics,
} from '@ticketera/observability';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { Logger } from 'pino';
import type { PagosConfig } from './config';
import { PagosDatabase, type Database } from './db/database';
import { ChargeExecutor } from './charges/charge.executor';
import { ChargeHandler } from './charges/charge.handler';
import type { ChargeResult } from './charges/charges.repository';
import { ChargesRepository } from './charges/charges.repository';
import { CircuitBreaker } from './charges/circuit-breaker';
import type { CircuitLanes } from './charges/circuit-lanes';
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
import {
  createPagosMetrics,
  createPagosTelemetry,
  DEMO_TELEMETRY,
  DemoTelemetryRuntime,
} from './telemetry';

export const CIRCUIT_BREAKERS = Symbol('CIRCUIT_BREAKERS');

class MessagingRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private messaging?: MessagingHandle;

  constructor(
    private readonly config: PagosConfig,
    private readonly db: PagosDatabase,
    private readonly connection: ReturnType<typeof createAmqpConnection>,
    private readonly chargeHandler: ChargeHandler,
    private readonly refundHandler: RefundHandler,
    private readonly logger: Logger,
    private readonly metrics: ServiceMetrics,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Las dos colas cobran igual; solo cambia quién espera a quién.
    const handlers: Pick<
      Extract<ConsumerSpec<Database>, { kind: 'two-phase' }>,
      'begin' | 'finish'
    > = {
      begin: (envelope) =>
        envelope.type === MESSAGE_TYPES.PAYMENTS_REFUND
          ? this.refundHandler.begin(envelope)
          : this.chargeHandler.begin(envelope),
      finish: (trx, envelope, result) =>
        envelope.type === MESSAGE_TYPES.PAYMENTS_REFUND
          ? this.refundHandler.finish(trx, envelope, result as RefundResult)
          : this.chargeHandler.finish(trx, envelope, result as ChargeResult),
    };
    this.messaging = await startMessaging({
      db: this.db,
      connection: this.connection,
      logger: this.logger,
      relay: {
        enabled: this.config.OUTBOX_RELAY_ENABLED,
        intervalMs: this.config.OUTBOX_RELAY_INTERVAL_MS,
        maxAttempts: this.config.OUTBOX_MAX_ATTEMPTS,
      },
      onOutcome: this.metrics.onMessage,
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
          ...handlers,
        },
        {
          // Cobros con falla de demo: los lentos solo esperan entre sí.
          kind: 'two-phase',
          queue: {
            service: 'pagos',
            queue: 'demo',
            bindings: [PAYMENTS_CHARGE_DEMO_ROUTING_KEY],
            prefetch: 1,
          },
          ...handlers,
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
    // La telemetría necesita el circuito y el circuito le avisa: esta referencia,
    // propia de cada aplicación, evita inyectarlos mutuamente.
    let telemetry: DemoTelemetry | undefined;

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
          provide: CIRCUIT_BREAKERS,
          inject: [PinoLogger],
          useFactory: (logger: PinoLogger): CircuitLanes => {
            const create = (resetMs?: number) =>
              new CircuitBreaker({
                failureThreshold: config.CIRCUIT_FAILURE_THRESHOLD,
                windowMs: config.CIRCUIT_WINDOW_MS,
                openMs: config.CIRCUIT_OPEN_MS,
                resetMs,
                onStateChange: () => telemetry?.beat(),
                logger: logger.logger,
              });
            // Solo el de demo se cierra solo: los pagos normales no lo prueban.
            return {
              normal: create(),
              demo: create(config.CIRCUIT_DEMO_RESET_MS),
            };
          },
        },
        {
          provide: SERVICE_METRICS,
          inject: [CIRCUIT_BREAKERS, PinoLogger],
          useFactory: (breakers: CircuitLanes, logger: PinoLogger) =>
            createPagosMetrics(breakers, logger.logger),
        },
        {
          provide: DEMO_TELEMETRY,
          inject: [
            AMQP_CONNECTION,
            CIRCUIT_BREAKERS,
            PostgresHealthIndicator,
            RabbitmqHealthIndicator,
            PinoLogger,
          ],
          useFactory: (
            connection: ReturnType<typeof createAmqpConnection>,
            breakers: CircuitLanes,
            postgres: PostgresHealthIndicator,
            rabbitmq: RabbitmqHealthIndicator,
            logger: PinoLogger,
          ) => {
            telemetry = createPagosTelemetry({
              connection,
              breakers,
              postgres,
              rabbitmq,
              logger: logger.logger,
            });
            return telemetry;
          },
        },
        {
          provide: DemoTelemetryRuntime,
          inject: [DEMO_TELEMETRY],
          useFactory: (demo: DemoTelemetry) => new DemoTelemetryRuntime(demo),
        },
        {
          provide: ChargeExecutor,
          inject: [
            ChargesRepository,
            PasarelaClient,
            CIRCUIT_BREAKERS,
            PinoLogger,
            DEMO_TELEMETRY,
          ],
          useFactory: (
            charges: ChargesRepository,
            pasarela: PasarelaClient,
            breakers: CircuitLanes,
            logger: PinoLogger,
            demo: DemoTelemetry,
          ) =>
            new ChargeExecutor(
              charges,
              pasarela,
              breakers,
              logger.logger,
              config.CHARGE_RETRY_BASE_DELAY_MS,
              undefined,
              demo,
            ),
        },
        {
          provide: ChargeHandler,
          inject: [
            ChargesRepository,
            ChargeExecutor,
            PinoLogger,
            DEMO_TELEMETRY,
          ],
          useFactory: (
            charges: ChargesRepository,
            executor: ChargeExecutor,
            logger: PinoLogger,
            demo: DemoTelemetry,
          ) => new ChargeHandler(charges, executor, logger.logger, demo),
        },
        {
          provide: RefundHandler,
          inject: [
            ChargesRepository,
            RefundsRepository,
            PasarelaClient,
            PinoLogger,
            PagosDatabase,
            DEMO_TELEMETRY,
          ],
          useFactory: (
            charges: ChargesRepository,
            refunds: RefundsRepository,
            pasarela: PasarelaClient,
            logger: PinoLogger,
            db: PagosDatabase,
            demo: DemoTelemetry,
          ) =>
            new RefundHandler(
              charges,
              refunds,
              pasarela,
              logger.logger,
              config.CHARGE_RETRY_BASE_DELAY_MS,
              undefined,
              db,
              demo,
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
            DEMO_TELEMETRY,
          ],
          useFactory: (
            charges: ChargesRepository,
            refunds: RefundsRepository,
            executor: ChargeExecutor,
            refundHandler: RefundHandler,
            db: PagosDatabase,
            logger: PinoLogger,
            demo: DemoTelemetry,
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
              telemetry: demo,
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
            SERVICE_METRICS,
          ],
          useFactory: (
            db: PagosDatabase,
            connection: ReturnType<typeof createAmqpConnection>,
            chargeHandler: ChargeHandler,
            refundHandler: RefundHandler,
            logger: PinoLogger,
            metrics: ServiceMetrics,
          ) =>
            new MessagingRuntime(
              config,
              db,
              connection,
              chargeHandler,
              refundHandler,
              logger.logger,
              metrics,
            ),
        },
      ],
    };
  }
}
