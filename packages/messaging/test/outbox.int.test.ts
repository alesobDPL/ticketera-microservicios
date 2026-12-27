import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { connect, type ChannelModel } from 'amqplib';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import pino from 'pino';
import {
  assertTopology, buildEnvelope, createAmqpConnection, createMessagingTables,
  type MessagingDatabase, OutboxRelay, writeOutbox,
} from '../src';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === 'string') {
          reject(error ?? new Error('No se pudo elegir un puerto para RabbitMQ'));
        } else {
          resolve(address.port);
        }
      });
    });
  });
}

describe('Outbox transaccional', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let db: Kysely<MessagingDatabase>;
  let broker: ChannelModel;
  let connection: ReturnType<typeof createAmqpConnection>;
  const logger = pino({ enabled: false });
  const type = MESSAGE_TYPES.PAYMENTS_CHARGE;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' }).start();
    db = new Kysely({ dialect: new PostgresDialect({
      pool: new Pool({ connectionString: postgres.getConnectionUri() }),
    }) });
    await createMessagingTables(db);
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(Wait.forHttp('/api/health/checks/ready-to-serve-clients', 15672)
        .withBasicCredentials('guest', 'guest'))
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, { container: 5672, host: await freePort() }).start();
    const url = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(url);
    connection = createAmqpConnection({ url, logger });
    await connection.connect({ timeout: 5_000 });
  }, 240_000);

  afterAll(async () => {
    await Promise.all([broker?.close(), connection?.close(), db?.destroy()]);
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  it('descarta el sobre escrito en una transacción revertida', async () => {
    const channel = await broker.createConfirmChannel();
    await assertTopology(channel, { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 });
    const envelope = buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 9000, demoFault: 'none' },
    });
    // La comprobación se integra en typecheck sin ejecutar la llamada de tipo incorrecto.
    const rejectsDatabase = () => {
      // @ts-expect-error writeOutbox requiere una transacción, no una instancia de Kysely.
      return writeOutbox(db, envelope);
    };
    void rejectsDatabase;

    const rollback = new Error('Revertir operación de dominio');
    await expect(db.transaction().execute(async (trx) => {
      await writeOutbox(trx, envelope);
      expect(await trx.selectFrom('outbox').selectAll().executeTakeFirstOrThrow()).toMatchObject({
        id: envelope.messageId, type, routing_key: type, payload: envelope,
      });
      throw rollback;
    })).rejects.toBe(rollback);

    const relay = new OutboxRelay({ db, connection, logger, intervalMs: 500, batchSize: 100 });
    await relay.runOnce();
    expect(await channel.get('pagos.commands', { noAck: true })).toBe(false);
    expect(await db.selectFrom('outbox').selectAll().execute()).toEqual([]);
  });

  async function commitAndRelay(options?: { routingKey?: string }) {
    const channel = await broker.createConfirmChannel();
    const commands = { service: 'pagos', queue: 'commands', bindings: [type], prefetch: 1 };
    const demo = { service: 'pagos', queue: 'demo', bindings: ['payments.charge.demo'], prefetch: 1 };
    await assertTopology(channel, commands);
    await assertTopology(channel, demo);
    const envelope = buildEnvelope({
      type, correlationId: randomUUID(),
      payload: { reservationId: randomUUID(), userId: randomUUID(), amount: 9000, demoFault: 'none' },
    });
    await db.transaction().execute((trx) => writeOutbox(trx, envelope, options));
    const row = await db.selectFrom('outbox').selectAll()
      .where('id', '=', envelope.messageId).executeTakeFirstOrThrow();

    const relay = new OutboxRelay({ db, connection, logger, intervalMs: 500, batchSize: 100 });
    await relay.runOnce();
    const received = {
      commands: await channel.get('pagos.commands', { noAck: true }),
      demo: await channel.get('pagos.demo', { noAck: true }),
    };
    await channel.close();
    return { envelope, row, received };
  }

  it('sin opciones, la clave de ruteo es el tipo del sobre', async () => {
    const { envelope, row, received } = await commitAndRelay();

    expect(row).toMatchObject({ type, routing_key: type, payload: envelope });
    expect(received.demo).toBe(false);
    if (!received.commands) throw new Error('El mensaje no llegó a pagos.commands');
    expect(received.commands.fields.routingKey).toBe(type);
  });

  it('con routingKey guarda esa clave y el mismo tipo, y el relé la usa', async () => {
    const { envelope, row, received } = await commitAndRelay({ routingKey: 'payments.charge.demo' });

    expect(row).toMatchObject({ type, routing_key: 'payments.charge.demo', payload: envelope });
    expect(received.commands).toBe(false);
    if (!received.demo) throw new Error('El mensaje no llegó a pagos.demo');
    expect(received.demo.fields.routingKey).toBe('payments.charge.demo');
    expect(received.demo.properties.type).toBe(type);
  });
});
