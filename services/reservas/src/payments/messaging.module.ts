import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import {
  startMessaging,
  type createAmqpConnection,
  type MessagingHandle,
} from '@ticketera/messaging';
import type { ServiceMetrics } from '@ticketera/observability';
import type { Logger } from 'pino';
import type { ReservasConfig } from '../config';
import type { ReservasDatabase } from '../db/database';
import type { PaymentResultHandler } from './payment-result.handler';

export class MessagingRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private messaging?: MessagingHandle;

  constructor(
    private readonly config: ReservasConfig,
    private readonly db: ReservasDatabase,
    private readonly connection: ReturnType<typeof createAmqpConnection> | null,
    private readonly handler: PaymentResultHandler,
    private readonly logger: Logger,
    private readonly metrics: ServiceMetrics,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.messaging = await startMessaging({
      db: this.db,
      connection: this.connection,
      logger: this.logger,
      onOutcome: this.metrics.onMessage,
      relay: {
        enabled: this.config.OUTBOX_RELAY_ENABLED,
        intervalMs: this.config.OUTBOX_RELAY_INTERVAL_MS,
        maxAttempts: this.config.OUTBOX_MAX_ATTEMPTS,
      },
      consumers: [
        {
          kind: 'idempotent',
          queue: {
            service: 'reservas',
            queue: 'events',
            bindings: [
              MESSAGE_TYPES.PAYMENT_APPROVED,
              MESSAGE_TYPES.PAYMENT_REJECTED,
              MESSAGE_TYPES.PAYMENT_REFUNDED,
            ],
            prefetch: 10,
          },
          handle: (trx, envelope) => this.handler.handle(trx, envelope),
        },
      ],
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.messaging) {
      await this.messaging.stop();
    } else {
      // La conexión se crea antes de la validación del catálogo.
      await this.connection?.close();
    }
  }
}
