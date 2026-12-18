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
  createTwoPhaseConsumer,
  OutboxRelay,
} from '@ticketera/messaging';
import { createLoggerParams } from '@ticketera/observability';
import type {
  AmqpConnectionManager,
  ChannelWrapper,
} from 'amqp-connection-manager';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { Logger } from 'pino';
import type { PagosConfig } from './config';
import { PagosDatabase } from './db/database';
import { ChargeHandler } from './charges/charge.handler';
import { ChargesRepository } from './charges/charges.repository';
import { PasarelaClient } from './charges/pasarela.client';
import { HealthController } from './health/health.controller';
import { PostgresHealthIndicator } from './health/postgres.indicator';
import {
  AMQP_CONNECTION,
  RabbitmqHealthIndicator,
} from './health/rabbitmq.indicator';

class MessagingRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private consumer?: ChannelWrapper;
  private relay?: OutboxRelay;

  constructor(
    private readonly config: PagosConfig,
    private readonly db: PagosDatabase,
    private readonly connection: AmqpConnectionManager,
    private readonly handler: ChargeHandler,
    private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    // createTwoPhaseConsumer declara la topología y la restaura al reconectar.
    this.consumer = createTwoPhaseConsumer({
      db: this.db,
      connection: this.connection,
      logger: this.logger,
      queue: {
        service: 'pagos',
        queue: 'commands',
        bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE],
        prefetch: 1,
      },
      begin: (envelope) => this.handler.begin(envelope),
      finish: (trx, envelope, result) =>
        this.handler.finish(trx, envelope, result),
    });
    if (this.config.OUTBOX_RELAY_ENABLED) {
      this.relay = new OutboxRelay({
        db: this.db,
        connection: this.connection,
        logger: this.logger,
        intervalMs: this.config.OUTBOX_RELAY_INTERVAL_MS,
        batchSize: 50,
      });
      this.relay.start();
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.consumer?.close();
      await this.relay?.stop();
    } finally {
      await this.connection.close();
    }
  }
}

@Module({
  controllers: [HealthController],
  providers: [
    PostgresHealthIndicator,
    RabbitmqHealthIndicator,
    ChargesRepository,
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
          provide: ChargeHandler,
          inject: [ChargesRepository, PasarelaClient, PinoLogger],
          useFactory: (
            charges: ChargesRepository,
            pasarela: PasarelaClient,
            logger: PinoLogger,
          ) => new ChargeHandler(charges, pasarela, logger.logger),
        },
        {
          provide: MessagingRuntime,
          inject: [PagosDatabase, AMQP_CONNECTION, ChargeHandler, PinoLogger],
          useFactory: (
            db: PagosDatabase,
            connection: AmqpConnectionManager,
            handler: ChargeHandler,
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
      ],
    };
  }
}
