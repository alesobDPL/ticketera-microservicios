import type { MessageEnvelope } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { MessagingDatabase, OutboxTable } from './schema';
import { assertTicketeraExchange, TICKETERA_EXCHANGE } from './topology';

interface OutboxRelayOptions {
  db: Kysely<MessagingDatabase>;
  connection: AmqpConnectionManager;
  logger: Pick<Logger, 'warn'>;
  intervalMs: number;
  batchSize: number;
}

export class OutboxRelay {
  private readonly publisher: ChannelWrapper;
  private timer?: ReturnType<typeof setInterval>;
  private currentRun?: Promise<void>;

  constructor(private readonly options: OutboxRelayOptions) {
    this.publisher = options.connection.createChannel({
      confirm: true,
      publishTimeout: 5_000,
      setup: assertTicketeraExchange,
    });
    this.publisher.on('error', (err) => options.logger.warn({ err }, 'Falló el canal del relé'));
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.currentRun) return;
      void this.runOnce().catch((err) => this.options.logger.warn({ err }, 'Falló la vuelta del relé'));
    }, this.options.intervalMs);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.currentRun;
  }

  runOnce(): Promise<void> {
    this.currentRun ??= this.publishBatch().finally(() => { this.currentRun = undefined; });
    return this.currentRun;
  }

  private async publishBatch(): Promise<void> {
    const { db, batchSize, logger } = this.options;
    await db.transaction().execute(async (trx) => {
      const rows = await trx.selectFrom('outbox').selectAll()
        .where('published_at', 'is', null)
        .orderBy('created_at')
        .limit(batchSize)
        .forUpdate()
        .skipLocked()
        .execute();

      for (const row of rows) {
        const { correlationId } = row.payload as MessageEnvelope<string, unknown>;
        try {
          await this.publish(row, correlationId);
        } catch (err) {
          logger.warn({ err, messageId: row.id, correlationId }, 'No se pudo publicar el mensaje del outbox');
          await trx.updateTable('outbox')
            .set(({ eb, ref }) => ({ attempts: eb(ref('attempts'), '+', 1) }))
            .where('id', '=', row.id).execute();
          continue;
        }
        await trx.updateTable('outbox').set({ published_at: new Date() })
          .where('id', '=', row.id).execute();
      }
    });
  }

  private async publish(row: Selectable<OutboxTable>, correlationId: string): Promise<void> {
    if (!this.options.connection.isConnected()) throw new Error('RabbitMQ no está conectado');
    await this.publisher.publish(TICKETERA_EXCHANGE, row.routing_key, Buffer.from(JSON.stringify(row.payload)), {
      persistent: true,
      contentType: 'application/json',
      messageId: row.id,
      type: row.type,
      headers: { 'message-id': row.id, type: row.type, 'x-correlation-id': correlationId },
    });
  }
}
