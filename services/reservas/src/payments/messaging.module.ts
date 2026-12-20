import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { MESSAGE_TYPES, type F3Message } from '@ticketera/contracts';
import { createIdempotentConsumer, OutboxRelay } from '@ticketera/messaging';
import type {
  AmqpConnectionManager,
  ChannelWrapper,
} from 'amqp-connection-manager';
import type { Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { ReservasConfig } from '../config';
import type { Database, ReservasDatabase } from '../db/database';
import type { PaymentResultHandler } from './payment-result.handler';

type AfterCommit = () => Promise<void>;

// El consumidor compartido controla la transacción y el ack. Esta vista de Kysely
// ejecuta el efecto del handler solo cuando execute ha confirmado la transacción.
function consumerDatabase(
  db: ReservasDatabase,
  effects: WeakMap<Transaction<Database>, AfterCommit>,
) {
  const consumerDb = db.withoutPlugins();
  consumerDb.transaction = () => {
    const builder = db.transaction().setIsolationLevel('read committed');
    const execute = builder.execute.bind(builder);
    builder.execute = async (callback) => {
      let afterCommit: AfterCommit | undefined;
      const result = await execute(async (trx) => {
        const outcome = await callback(trx);
        afterCommit = effects.get(trx);
        return outcome;
      });
      await afterCommit?.();
      return result;
    };
    return builder;
  };
  return consumerDb;
}

// El relé compartido registra sus fallos. Añade el log del envío confirmado por
// RabbitMQ usando solo los identificadores del sobre, sin registrar su contenido.
function relayConnection(
  connection: AmqpConnectionManager,
  logger: Logger,
): AmqpConnectionManager {
  return new Proxy(connection, {
    get(target, property) {
      if (property === 'createChannel') {
        const createChannel: AmqpConnectionManager['createChannel'] = (
          options,
        ) => {
          const channel = target.createChannel(options);
          channel.publish = new Proxy(channel.publish, {
            apply(
              publish,
              receiver,
              args: Parameters<ChannelWrapper['publish']>,
            ) {
              const result: unknown = Reflect.apply(publish, receiver, args);
              const content = args[2];
              if (!(result instanceof Promise) || !Buffer.isBuffer(content))
                return result;
              return result.then((published: boolean) => {
                const { correlationId, messageId, type, payload } = JSON.parse(
                  content.toString('utf8'),
                ) as F3Message;
                logger.info(
                  {
                    correlationId,
                    reservationId: payload.reservationId,
                    messageId,
                    type,
                  },
                  'Mensaje publicado',
                );
                return published;
              });
            },
          });
          return channel;
        };
        return createChannel;
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export class MessagingRuntime
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private consumer?: ChannelWrapper;
  private relay?: OutboxRelay;

  constructor(
    private readonly config: ReservasConfig,
    private readonly db: ReservasDatabase,
    private readonly connection: AmqpConnectionManager | null,
    private readonly handler: PaymentResultHandler,
    private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.connection) return;
    const effects = new WeakMap<Transaction<Database>, AfterCommit>();
    this.consumer = createIdempotentConsumer({
      db: consumerDatabase(this.db, effects),
      connection: this.connection,
      logger: this.logger,
      queue: {
        service: 'reservas',
        queue: 'events',
        bindings: [
          MESSAGE_TYPES.PAYMENT_APPROVED,
          MESSAGE_TYPES.PAYMENT_REJECTED,
        ],
        prefetch: 10,
      },
      handle: async (trx, envelope) => {
        effects.set(trx, await this.handler.handle(trx, envelope));
      },
    });
    if (this.config.OUTBOX_RELAY_ENABLED) {
      this.relay = new OutboxRelay({
        db: this.db,
        connection: relayConnection(this.connection, this.logger),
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
      await this.connection?.close();
    }
  }
}
