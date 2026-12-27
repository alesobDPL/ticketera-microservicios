import type { AmqpConnectionManager } from 'amqp-connection-manager';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import { createIdempotentConsumer, createTwoPhaseConsumer, type MessageOutcome } from './consumer';
import { OutboxRelay } from './relay';
import type { MessagingDatabase } from './schema';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Cada consumidor de dos fases puede tener un resultado distinto.
export type ConsumerSpec<DB extends MessagingDatabase = MessagingDatabase, Result = any> =
  | ({ kind: 'idempotent' } & Pick<Parameters<typeof createIdempotentConsumer<DB>>[0], 'queue' | 'handle'>)
  | ({ kind: 'two-phase' } & Pick<Parameters<typeof createTwoPhaseConsumer<DB, Result>>[0], 'queue' | 'begin' | 'finish'>);

export interface MessagingHandle {
  stop(): Promise<void>;
}

interface MessagingOptions<DB extends MessagingDatabase> {
  db: Kysely<DB>;
  connection: AmqpConnectionManager | null;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  relay: { enabled: boolean; intervalMs: number; batchSize?: number; maxAttempts?: number };
  consumers: ConsumerSpec<DB>[];
  onOutcome?: (outcome: MessageOutcome) => void;
}

export async function startMessaging<DB extends MessagingDatabase>({
  db, connection, logger, relay, consumers, onOutcome,
}: MessagingOptions<DB>): Promise<MessagingHandle> {
  if (!connection) return { async stop() {} };

  const options = { db, connection, logger, onOutcome };
  const channels = consumers.map((spec) => spec.kind === 'idempotent'
    ? createIdempotentConsumer({ ...options, queue: spec.queue, handle: spec.handle })
    : createTwoPhaseConsumer({ ...options, queue: spec.queue, begin: spec.begin, finish: spec.finish }));
  // El relé solo usa las tablas garantizadas por MessagingDatabase.
  const outboxRelay = relay.enabled ? new OutboxRelay({
    db: db as unknown as Kysely<MessagingDatabase>,
    connection, logger, intervalMs: relay.intervalMs, batchSize: relay.batchSize, maxAttempts: relay.maxAttempts,
  }) : undefined;
  outboxRelay?.start();

  return {
    async stop() {
      try {
        const closed = await Promise.allSettled(channels.map((channel) => channel.close()));
        const failed = closed.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
      } finally {
        try {
          await outboxRelay?.stop();
        } finally {
          await connection.close();
        }
      }
    },
  };
}
