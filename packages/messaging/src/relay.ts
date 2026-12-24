import type { MessageEnvelope } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Kysely, Selectable } from 'kysely';
import type { Logger } from 'pino';
import type { MessagingDatabase, OutboxTable } from './schema';
import { assertTicketeraExchange, TICKETERA_EXCHANGE } from './topology';

interface OutboxRelayOptions {
  db: Kysely<MessagingDatabase>;
  connection: AmqpConnectionManager;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  intervalMs: number;
  batchSize?: number;
  maxAttempts?: number;
}

export class OutboxRelay {
  private readonly publisher: ChannelWrapper;
  private timer?: ReturnType<typeof setInterval>;
  private currentRun?: Promise<void>;

  constructor(private readonly options: OutboxRelayOptions) {
    this.publisher = options.connection.createChannel({
      confirm: true,
      publishTimeout: 2_000,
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
    const { db, connection, batchSize = 100, maxAttempts = 10, logger } = this.options;
    if (!connection.isConnected()) {
      logger.warn('Se omitió la tanda del outbox porque RabbitMQ no está conectado');
      return;
    }

    const rows = await db.transaction().execute(async (trx) => {
      const rows = await trx.selectFrom('outbox').selectAll()
        .where('published_at', 'is', null)
        .where('attempts', '<', maxAttempts)
        .orderBy('created_at')
        .limit(batchSize)
        .forUpdate()
        .skipLocked()
        .execute();

      if (rows.length) {
        await trx.updateTable('outbox')
          .set(({ eb, ref }) => ({ attempts: eb(ref('attempts'), '+', 1) }))
          .where('id', 'in', rows.map((row) => row.id)).execute();
      }
      return rows;
    });

    const results = await Promise.allSettled(rows.map((row) => this.publish(row)));
    const confirmed: string[] = [];
    for (const [index, row] of rows.entries()) {
      const result = results[index];
      if (result.status === 'fulfilled') {
        confirmed.push(row.id);
        continue;
      }

      const { correlationId } = row.payload as MessageEnvelope<string, unknown>;
      const context = { err: result.reason, messageId: row.id, correlationId };
      if (row.attempts + 1 >= maxAttempts) {
        logger.error(context, 'Mensaje del outbox apartado');
      } else {
        logger.warn(context, 'No se pudo publicar el mensaje del outbox');
      }
    }
    if (confirmed.length) {
      await db.updateTable('outbox').set({ published_at: new Date() })
        .where('id', 'in', confirmed).execute();
    }
  }

  private async publish(row: Selectable<OutboxTable>): Promise<void> {
    if (!this.options.connection.isConnected()) throw new Error('RabbitMQ no está conectado');
    const { correlationId, payload } = row.payload as MessageEnvelope<string, { reservationId?: string }>;
    await this.publisher.publish(TICKETERA_EXCHANGE, row.routing_key, Buffer.from(JSON.stringify(row.payload)), {
      persistent: true,
      contentType: 'application/json',
      messageId: row.id,
      type: row.type,
      headers: { 'message-id': row.id, type: row.type, 'x-correlation-id': correlationId },
    });
    this.options.logger.info({
      messageId: row.id, type: row.type, correlationId, reservationId: payload?.reservationId,
    }, 'Mensaje publicado');
  }
}
