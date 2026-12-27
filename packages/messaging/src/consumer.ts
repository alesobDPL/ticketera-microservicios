import { MessageEnvelopeSchema, MessageSchemas, type F3Message, type MessageType } from '@ticketera/contracts';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { MessagingDatabase } from './schema';
import { assertTopology, DELIVERY_LIMIT, type TopologyOptions } from './topology';

export type MessageOutcome = {
  queue: string;
  /** Tipo del contrato validado; 'unknown' si el mensaje no se pudo leer. */
  type: string;
  outcome: 'processed' | 'duplicate' | 'retried' | 'dead_lettered' | 'invalid';
};

interface ConsumerOptions<DB extends MessagingDatabase> {
  db: Kysely<DB>;
  connection: AmqpConnectionManager;
  queue: TopologyOptions;
  logger: Pick<Logger, 'info' | 'warn' | 'error'>;
  onOutcome?: (outcome: MessageOutcome) => void;
}

export type AfterCommit = () => Promise<void>;
type Handler<DB extends MessagingDatabase> = (trx: Transaction<DB>, envelope: F3Message) => Promise<void | AfterCommit>;
type BeginResult<Result> = { done: Result } | { retry: unknown };
type Outcome = { duplicate: boolean; afterCommit?: void | AfterCommit } | { retry: unknown };

async function registerMessage<DB extends MessagingDatabase>(trx: Transaction<DB>, envelope: F3Message): Promise<boolean> {
  const inserted = await sql`
    insert into processed_messages (message_id, type) values (${envelope.messageId}, ${envelope.type})
    on conflict (message_id) do nothing
  `.execute(trx);
  return inserted.numAffectedRows === 1n;
}

function parseMessage(message: ConsumeMessage): F3Message {
  const body: unknown = JSON.parse(message.content.toString('utf8'));
  const { type } = MessageEnvelopeSchema.parse(body);
  if (!Object.hasOwn(MessageSchemas, type)) throw new Error(`Tipo de mensaje desconocido: ${type}`);
  return MessageSchemas[type as MessageType].parse(body);
}

async function processDelivery(
  channel: Channel,
  message: ConsumeMessage,
  logger: ConsumerOptions<MessagingDatabase>['logger'],
  process: (envelope: F3Message) => Promise<Outcome>,
  report: (type: string, outcome: MessageOutcome['outcome']) => void,
): Promise<void> {
  let envelope: F3Message;
  try {
    envelope = parseMessage(message);
  } catch (err) {
    logger.error({ err, messageId: message.properties.messageId,
      correlationId: message.properties.headers?.['x-correlation-id'] }, 'Mensaje inválido');
    report('unknown', 'invalid');
    channel.nack(message, false, false);
    return;
  }

  const context = { messageId: envelope.messageId, correlationId: envelope.correlationId };
  let outcome: Outcome;
  try {
    outcome = await process(envelope);
  } catch (err) {
    outcome = { retry: err };
  }

  if ('retry' in outcome) {
    logger.warn({ ...context, err: outcome.retry }, 'Falló el procesamiento del mensaje');
    // El contador del broker excluye la entrega inicial.
    const deliveryCount = message.properties.headers?.['x-delivery-count'];
    const redeliveries = typeof deliveryCount === 'number' && deliveryCount >= 0 ? deliveryCount : 0;
    const exhausted = redeliveries >= DELIVERY_LIMIT - 1;
    if (!exhausted) {
      const delayMs = Math.min(500 * 2 ** redeliveries, 10_000);
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
    report(envelope.type, exhausted ? 'dead_lettered' : 'retried');
    // Basic.Reject contabiliza el fallo cuando se reencola en una cola quorum.
    channel.reject(message, !exhausted);
    return;
  }

  if (outcome.duplicate) {
    logger.info(context, 'duplicado ignorado');
  } else if (outcome.afterCommit) {
    try {
      await outcome.afterCommit();
    } catch (err) {
      logger.warn({ ...context, err }, 'Falló el efecto posterior al commit');
    }
  }
  report(envelope.type, outcome.duplicate ? 'duplicate' : 'processed');
  channel.ack(message);
}

function createConsumer<DB extends MessagingDatabase>(
  { connection, queue, logger, onOutcome }: ConsumerOptions<DB>,
  process: (envelope: F3Message) => Promise<Outcome>,
): ChannelWrapper {
  const name = `${queue.service}.${queue.queue}`;
  // Avisar nunca rompe: un error del observador no puede dejar la entrega sin respuesta.
  const report = (type: string, outcome: MessageOutcome['outcome']): void => {
    try {
      onOutcome?.({ queue: name, type, outcome });
    } catch (err) {
      logger.warn({ err, queue: name, type, outcome }, 'Falló el aviso del resultado del mensaje');
    }
  };
  const consumer = connection.createChannel({
    name,
    async setup(channel: Channel) {
      await assertTopology(channel, queue);
      await channel.consume(name, (message) => {
        if (!message) return;
        // El ack debe salir por el mismo canal que recibió el delivery tag.
        void processDelivery(channel, message, logger, process, report).catch((err) => {
          logger.warn({ err, queue: name, messageId: message.properties.messageId }, 'No se pudo responder a la entrega');
        });
      }, { noAck: false });
    },
  });
  consumer.on('error', (err) => logger.error({ err, queue: name }, 'Falló el canal del consumidor'));
  return consumer;
}

export function createIdempotentConsumer<DB extends MessagingDatabase>(
  options: ConsumerOptions<DB> & { handle: Handler<DB> },
): ChannelWrapper {
  const { db, handle } = options;
  return createConsumer(options, (envelope) => db.transaction().execute(async (trx) => {
    if (!await registerMessage(trx, envelope)) return { duplicate: true };
    const afterCommit = await handle(trx, envelope);
    return { duplicate: false, afterCommit };
  }));
}

export function createTwoPhaseConsumer<DB extends MessagingDatabase, Result>(
  options: ConsumerOptions<DB> & {
    begin: (envelope: F3Message) => Promise<BeginResult<Result>>;
    finish: (trx: Transaction<DB>, envelope: F3Message, result: Result) => Promise<void | AfterCommit>;
  },
): ChannelWrapper {
  const { db, begin, finish } = options;
  return createConsumer(options, async (envelope) => {
    const alreadyProcessed = await sql`
      select message_id from processed_messages where message_id = ${envelope.messageId}
    `.execute(db);
    if (alreadyProcessed.rows.length) return { duplicate: true };

    const result = await begin(envelope);
    if ('retry' in result) return result;

    return db.transaction().execute(async (trx) => {
      if (!await registerMessage(trx, envelope)) return { duplicate: true };
      const afterCommit = await finish(trx, envelope, result.done);
      return { duplicate: false, afterCommit };
    });
  });
}
