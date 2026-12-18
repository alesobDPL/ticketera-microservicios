import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from 'testcontainers';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import {
  CORRELATION_HEADER,
  DEMO_FAULT_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  MESSAGE_TYPES,
  PaymentApprovedSchema,
  PaymentRejectedSchema,
  type DemoFault,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';

jest.setTimeout(120_000);

async function freePort(): Promise<number> {
  const server = createTcpServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Puerto de prueba no disponible');
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

async function eventually<T>(
  read: () => Promise<T>,
  description: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 15_000;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

describe('Cobros de pagos', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let app: NestExpressApplication | undefined;
  let pasarela: NestExpressApplication | undefined;
  let proxy: Server | undefined;
  let db: PagosDatabase;
  let store: ChargesStore;
  let calls: jest.SpyInstance;
  let resultQueue: string;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine')
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .start();
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withWaitStrategy(
        Wait.forHttp(
          '/api/health/checks/ready-to-serve-clients',
          15672,
        ).withBasicCredentials('guest', 'guest'),
      )
      .withStartupTimeout(90_000)
      .withExposedPorts(15672, { container: 5672, host: await freePort() })
      .start();
    broker = await connect(
      `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
    );
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'pagos',
      queue: 'commands',
      bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE],
      prefetch: 1,
    });
  }, 240_000);

  beforeEach(async () => {
    await publisher.purgeQueue('pagos.commands');
    await publisher.purgeQueue('pagos.dlq');
    resultQueue = (await publisher.assertQueue('', { exclusive: true })).queue;
    await publisher.bindQueue(resultQueue, 'ticketera', 'payment.*');
    pasarela = await createPasarelaApp({ PORT: 4010, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    store = pasarela.get(ChargesStore);
    calls = jest.spyOn(store, 'get');
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (proxy) {
      const closed = once(proxy, 'close');
      proxy.close();
      proxy.closeAllConnections();
      await closed;
      proxy = undefined;
    }
    await pasarela?.close();
    pasarela = undefined;
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
  });

  afterAll(async () => {
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function start(url?: string, timeout = 2000) {
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
        PASARELA_URL: url ?? (await pasarela!.getUrl()),
        PASARELA_TIMEOUT_MS: String(timeout),
        OUTBOX_RELAY_INTERVAL_MS: '25',
        LOG_LEVEL: 'silent',
      }),
    );
    db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('charges').execute();
    await app.init();
    await eventually(
      async () => (await publisher.checkQueue('pagos.commands')).consumerCount,
      'el consumidor',
    );
  }

  function charge(demoFault: DemoFault = 'none') {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: {
        reservationId: randomUUID(),
        userId: randomUUID(),
        amount: 1500,
        demoFault,
      },
    });
  }

  async function publish(envelope: object) {
    publisher.publish(
      'ticketera',
      MESSAGE_TYPES.PAYMENTS_CHARGE,
      Buffer.from(JSON.stringify(envelope)),
      { persistent: true },
    );
    await publisher.waitForConfirms();
  }

  async function result() {
    const message = await eventually(
      () => publisher.get(resultQueue, { noAck: true }),
      'el resultado publicado',
    );
    if (!message) throw new Error('Resultado ausente');
    return JSON.parse(message.content.toString()) as unknown;
  }

  it('aprueba el cobro y publica payment.approved con su causalidad', async () => {
    await start();
    const command = charge();
    await publish(command);
    const event = PaymentApprovedSchema.parse(await result());
    const row = await db
      .selectFrom('charges')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      status: 'APPROVED',
      reservation_id: command.payload.reservationId,
      user_id: command.payload.userId,
      amount_clp: command.payload.amount,
      provider_charge_id: event.payload.providerChargeId,
    });
    expect(event).toMatchObject({
      correlationId: command.correlationId,
      causationId: command.messageId,
      payload: {
        reservationId: command.payload.reservationId,
        chargeId: row.id,
      },
    });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledWith(row.id);
    expect(store.count()).toBe(1);
    expect(
      await db.selectFrom('processed_messages').select('message_id').execute(),
    ).toEqual([{ message_id: command.messageId }]);
    expect(await db.selectFrom('outbox').select('id').execute()).toEqual([
      { id: event.messageId },
    ]);
  });

  it('rechaza fail con gateway_error y publica payment.rejected', async () => {
    await start();
    const command = charge('fail');
    await publish(command);
    const event = PaymentRejectedSchema.parse(await result());
    const row = await db
      .selectFrom('charges')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      status: 'REJECTED',
      rejection_reason: 'gateway_error',
      provider_charge_id: null,
    });
    expect(event).toMatchObject({
      correlationId: command.correlationId,
      causationId: command.messageId,
      payload: {
        reservationId: command.payload.reservationId,
        chargeId: row.id,
        reason: 'gateway_error',
      },
    });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(calls).toHaveBeenCalledWith(row.id);
    expect(store.count()).toBe(0);
    expect(
      await db.selectFrom('processed_messages').select('message_id').execute(),
    ).toEqual([{ message_id: command.messageId }]);
    expect(await db.selectFrom('outbox').select('id').execute()).toEqual([
      { id: event.messageId },
    ]);
  });

  it('ignora la reentrega y repite el resultado de otro comando para la misma reserva', async () => {
    await start();
    const command = charge();
    await publish(command);
    const first = PaymentApprovedSchema.parse(await result());
    await publish(command);
    const next = {
      ...command,
      messageId: randomUUID(),
      payload: { ...command.payload, demoFault: 'fail' },
    };
    await publish(next);
    const second = PaymentApprovedSchema.parse(await result());
    expect(second.payload).toEqual(first.payload);
    expect(second.causationId).toBe(next.messageId);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(await db.selectFrom('charges').selectAll().execute()).toHaveLength(
      1,
    );
    expect(
      await db.selectFrom('processed_messages').selectAll().execute(),
    ).toHaveLength(2);
    expect(await db.selectFrom('outbox').selectAll().execute()).toHaveLength(2);
  });

  it('reencola el timeout con la misma clave y conserva un solo cobro', async () => {
    const upstream = await pasarela!.getUrl();
    const keys: unknown[] = [];
    const snapshots: unknown[] = [];
    proxy = createServer((req, res) => {
      void (async () => {
        keys.push(req.headers[IDEMPOTENCY_KEY_HEADER]);
        const holdResponse = keys.length === 1;
        // La fila debe ser visible y estar libre de bloqueos durante la llamada HTTP.
        const snapshot = await db.transaction().execute(async (trx) => {
          const row = await trx
            .selectFrom('charges')
            .selectAll()
            .forUpdate()
            .noWait()
            .executeTakeFirstOrThrow();
          return {
            row,
            processed: await trx
              .selectFrom('processed_messages')
              .selectAll()
              .execute(),
            outbox: await trx.selectFrom('outbox').selectAll().execute(),
          };
        });
        snapshots.push(snapshot);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const response = await fetch(`${upstream}/charges`, {
          method: 'POST',
          body: Buffer.concat(chunks).toString(),
          headers: {
            'content-type': 'application/json',
            [IDEMPOTENCY_KEY_HEADER]: String(
              req.headers[IDEMPOTENCY_KEY_HEADER],
            ),
            [DEMO_FAULT_HEADER]: String(req.headers[DEMO_FAULT_HEADER]),
            [CORRELATION_HEADER]: String(req.headers[CORRELATION_HEADER]),
          },
        });
        const body = await response.text();
        // El primer cobro sí llega a la pasarela, pero la respuesta queda retenida.
        if (holdResponse) return;
        res.writeHead(response.status, { 'content-type': 'application/json' });
        res.end(body);
      })().catch(() => {
        res.writeHead(500);
        res.end();
      });
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const address = proxy.address();
    if (!address || typeof address === 'string')
      throw new Error('Puerto del proxy no disponible');
    await start(`http://127.0.0.1:${address.port}`, 1000);
    const command = charge();
    await publish(command);
    const event = PaymentApprovedSchema.parse(await result());
    expect(snapshots).toEqual([
      {
        row: expect.objectContaining({
          id: event.payload.chargeId,
          status: 'PENDING',
          attempts: 0,
        }),
        processed: [],
        outbox: [],
      },
      {
        row: expect.objectContaining({
          id: event.payload.chargeId,
          status: 'PENDING',
          attempts: 1,
          last_error: 'timeout',
        }),
        processed: [],
        outbox: [],
      },
    ]);
    expect(keys).toEqual([event.payload.chargeId, event.payload.chargeId]);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(store.count()).toBe(1);
    expect(await db.selectFrom('charges').selectAll().execute()).toEqual([
      expect.objectContaining({
        id: event.payload.chargeId,
        status: 'APPROVED',
        attempts: 1,
      }),
    ]);
    expect(
      await db.selectFrom('processed_messages').selectAll().execute(),
    ).toHaveLength(1);
    expect(await db.selectFrom('outbox').selectAll().execute()).toHaveLength(1);
  });

  it('envía un payments.charge inválido a la DLQ sin crear cobro', async () => {
    await start();
    const command = charge();
    const invalid = { ...command, payload: { ...command.payload, amount: -1 } };
    await publish(invalid);
    const message = await eventually(
      () => publisher.get('pagos.dlq', { noAck: true }),
      'la DLQ',
    );
    if (!message) throw new Error('Mensaje ausente');
    expect(JSON.parse(message.content.toString())).toEqual(invalid);
    expect(calls).not.toHaveBeenCalled();
    expect(await db.selectFrom('charges').selectAll().execute()).toEqual([]);
    expect(await db.selectFrom('outbox').selectAll().execute()).toEqual([]);
    expect(
      await db.selectFrom('processed_messages').selectAll().execute(),
    ).toEqual([]);
  });
});
