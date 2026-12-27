import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server,
} from 'node:http';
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
  IDEMPOTENCY_KEY_HEADER,
  MESSAGE_TYPES,
  PaymentApprovedSchema,
  PaymentRejectedSchema,
  type DemoFault,
} from '@ticketera/contracts';
import { assertTopology, buildEnvelope } from '@ticketera/messaging';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesStore } from '../../pasarela-simulada/src/charges/charges.store';
import { CIRCUIT_BREAKERS } from '../src/app.module';
import { ChargeHandler } from '../src/charges/charge.handler';
import type { ChargeExecutor } from '../src/charges/charge.executor';
import { ChargesRepository } from '../src/charges/charges.repository';
import type { CircuitLanes } from '../src/charges/circuit-lanes';
import { PasarelaClient } from '../src/charges/pasarela.client';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { PendingReconciler } from '../src/reconcile/pending.reconciler';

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

/**
 * Proxy HTTP que reenvía todo a la pasarela real, salvo las primeras
 * `failVoidAttempts` llamadas a `POST /charges/:key/void`, que responde
 * con 503 sin reenviarlas. Permite simular una pasarela que rechaza la
 * anulación sin apagar el proceso completo (lo que afectaría también a
 * los intentos de cobro).
 */
function startVoidFailingProxy(targetUrl: string, failVoidAttempts: number) {
  const target = new URL(targetUrl);
  let voidCalls = 0;
  const server = createHttpServer((req, res) => {
    const isVoid = /\/charges\/[^/]+\/void$/.test(req.url ?? '');
    if (isVoid) voidCalls += 1;
    if (isVoid && voidCalls <= failVoidAttempts) {
      req.resume();
      res.writeHead(503);
      res.end();
      return;
    }
    const proxyReq = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    // Si el cliente corta la conexión con el proxy (p. ej. por el timeout del
    // fetch), hay que cortar también la conexión del proxy con la pasarela
    // real; si no, la pasarela nunca ve el corte y termina aprobando el
    // cobro igual (el modo "slow" detecta el corte del cliente para
    // descartar la aprobación).
    const onClientGone = () => proxyReq.destroy();
    req.once('aborted', onClientGone);
    res.once('close', onClientGone);
    req.pipe(proxyReq);
    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(502);
      }
      res.end();
    });
  });
  return { server, voidCallCount: () => voidCalls };
}

describe('Resiliencia de cobros de pagos', () => {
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
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await pasarela?.close();
    pasarela = undefined;
    if (proxy) {
      await new Promise<void>((resolve) => proxy!.close(() => resolve()));
      proxy = undefined;
    }
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
  });

  afterAll(async () => {
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function startPasarela(envOverrides: Record<string, string> = {}) {
    jest.replaceProperty(process, 'env', { ...process.env, ...envOverrides });
    pasarela = await createPasarelaApp({ PORT: 4010, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    store = pasarela.get(ChargesStore);
    calls = jest.spyOn(store, 'get');
  }

  async function start(overrides: Record<string, string> = {}) {
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
        PASARELA_URL: await pasarela!.getUrl(),
        PASARELA_TIMEOUT_MS: '200',
        OUTBOX_RELAY_INTERVAL_MS: '25',
        CHARGE_RETRY_BASE_DELAY_MS: '50',
        CIRCUIT_FAILURE_THRESHOLD: '4',
        CIRCUIT_WINDOW_MS: '60000',
        CIRCUIT_OPEN_MS: '15000',
        LOG_LEVEL: 'silent',
        ...overrides,
      }),
    );
    db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('refunds').execute();
    await db.deleteFrom('charges').execute();
    await app.init();
    await eventually(
      async () => (await publisher.checkQueue('pagos.commands')).consumerCount,
      'el consumidor',
    );
  }

  function charge(demoFault: DemoFault = 'none', reservationId = randomUUID()) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: {
        reservationId,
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

  it('reintenta tras cada incierto con backoff creciente antes de aprobar', async () => {
    await startPasarela({
      SLOW_ATTEMPT_DELAY_MS: '400',
      SLOW_APPROVE_DELAY_MS: '10',
      SLOW_FAILING_ATTEMPTS: '2',
    });
    await start({ PASARELA_TIMEOUT_MS: '200', CHARGE_RETRY_BASE_DELAY_MS: '50' });

    const timestamps: number[] = [];
    calls.mockImplementation((key: string) => {
      timestamps.push(Date.now());
      return (ChargesStore.prototype.get as (this: ChargesStore, key: string) => unknown).call(
        store,
        key,
      );
    });

    const command = charge('slow');
    await publish(command);
    const event = PaymentApprovedSchema.parse(await result());

    expect(calls).toHaveBeenCalledTimes(3);
    expect(timestamps).toHaveLength(3);
    const gap1 = timestamps[1] - timestamps[0];
    const gap2 = timestamps[2] - timestamps[1];
    // El primer reintento espera retryDelayMs(0, 50) además del tiempo de espera
    // del intento lento; el segundo (retryDelayMs(1, 50)) debe ser claramente mayor.
    expect(gap1).toBeGreaterThan(0);
    expect(gap2).toBeGreaterThan(gap1);

    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', event.payload.chargeId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'APPROVED', attempts: 3 });
    expect(store.count()).toBe(1);
  });

  it('abre el circuito tras agotar un cobro, rechaza al siguiente y cierra tras la espera', async () => {
    // Lento pero dentro del timeout: aprueba al primer intento.
    await startPasarela({
      SLOW_ATTEMPT_DELAY_MS: '20',
      SLOW_APPROVE_DELAY_MS: '10',
    });
    await start({
      PASARELA_TIMEOUT_MS: '200',
      CHARGE_RETRY_BASE_DELAY_MS: '10',
      CIRCUIT_FAILURE_THRESHOLD: '4',
      CIRCUIT_WINDOW_MS: '60000',
      CIRCUIT_OPEN_MS: '300',
    });
    const { demo, normal } = app!.get<CircuitLanes>(CIRCUIT_BREAKERS);

    await publish(charge('fail'));
    const rejectedA = PaymentRejectedSchema.parse(await result());
    expect(rejectedA.payload.reason).toBe('gateway_error');
    expect(calls).toHaveBeenCalledTimes(4);
    expect(demo.state()).toBe('open');
    expect(normal.state()).toBe('closed');

    await publish(charge('fail'));
    const rejectedB = PaymentRejectedSchema.parse(await result());
    expect(rejectedB.payload.reason).toBe('circuit_open');
    expect(calls).toHaveBeenCalledTimes(4);

    await delay(350);

    await publish(charge('slow'));
    const approvedC = PaymentApprovedSchema.parse(await result());
    expect(approvedC.payload.chargeId).toBeDefined();
    expect(calls).toHaveBeenCalledTimes(5);
    expect(demo.state()).toBe('closed');
  });

  it('ante incierto agotado anula el cobro, publica timeout y la clave queda marcada', async () => {
    await startPasarela({
      SLOW_ATTEMPT_DELAY_MS: '400',
      SLOW_APPROVE_DELAY_MS: '10',
      SLOW_FAILING_ATTEMPTS: '10',
    });
    await start({ PASARELA_TIMEOUT_MS: '200', CHARGE_RETRY_BASE_DELAY_MS: '10' });

    const command = charge('slow');
    await publish(command);
    const rejected = PaymentRejectedSchema.parse(await result());
    expect(rejected.payload.reason).toBe('timeout');

    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', rejected.payload.chargeId)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'REJECTED', rejection_reason: 'timeout', attempts: 4 });
    expect(row.void_requested_at).not.toBeNull();
    expect(row.voided_at).not.toBeNull();
    expect(store.count()).toBe(0);

    const pasarelaUrl = await pasarela!.getUrl();
    const retry = await fetch(new URL('/charges', pasarelaUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [IDEMPOTENCY_KEY_HEADER]: row.id,
      },
      body: JSON.stringify({ amountClp: 1500 }),
    });
    expect(retry.status).toBe(409);
  });

  it('si la anulación falla deja el cobro PENDING marcado; la reentrega solo anula', async () => {
    await startPasarela({
      SLOW_ATTEMPT_DELAY_MS: '300',
      SLOW_APPROVE_DELAY_MS: '10',
      SLOW_FAILING_ATTEMPTS: '10',
    });
    const pasarelaUrl = await pasarela!.getUrl();
    const { server, voidCallCount } = startVoidFailingProxy(pasarelaUrl, 4);
    proxy = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Proxy sin puerto asignado');
    const proxyUrl = `http://127.0.0.1:${address.port}`;

    await start({
      PASARELA_URL: proxyUrl,
      PASARELA_TIMEOUT_MS: '150',
      CHARGE_RETRY_BASE_DELAY_MS: '10',
    });

    const command = charge('slow');
    await publish(command);
    const rejected = PaymentRejectedSchema.parse(await result());
    expect(rejected.payload.reason).toBe('timeout');

    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', rejected.payload.chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('REJECTED');
    expect(row.void_requested_at).not.toBeNull();
    expect(row.voided_at).not.toBeNull();
    // Solo la primera entrega (antes de marcar void_requested_at) llamó a /charges;
    // la reentrega, con la marca ya puesta, nunca vuelve a cobrar.
    expect(calls).toHaveBeenCalledTimes(4);
    expect(voidCallCount()).toBeGreaterThanOrEqual(5);
  });

  it('retoma un cobro PENDING existente sin volver a cobrarlo desde cero', async () => {
    await startPasarela({});
    await start({ PASARELA_TIMEOUT_MS: '500', CHARGE_RETRY_BASE_DELAY_MS: '10' });

    const command = charge('none');
    const chargeId = randomUUID();
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: command.payload.reservationId,
        user_id: command.payload.userId,
        amount_clp: command.payload.amount,
        status: 'PENDING',
        attempts: 1,
        last_error: 'timeout',
        correlation_id: command.correlationId,
      })
      .execute();

    await publish(command);
    const event = PaymentApprovedSchema.parse(await result());

    expect(event.payload.chargeId).toBe(chargeId);
    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('APPROVED');
    expect(calls).toHaveBeenCalledTimes(1);
    expect(store.count()).toBe(1);
  });

  it('reconcilia la aprobación tardía tras pedir la anulación de un cobro incierto', async () => {
    await startPasarela({});
    await start({ PENDING_RECONCILE_ENABLED: 'false' });
    const repo = app!.get(ChargesRepository);
    const gateway = app!.get(PasarelaClient);
    const reconciler = app!.get(PendingReconciler);

    const command = charge('none');
    const { id: chargeId } = await repo.findOrCreate(command);
    await repo.recordAttempt(chargeId, 'timeout');
    await repo.requestVoid(chargeId);

    const approval = await gateway.charge(
      chargeId,
      command.payload.amount,
      'none',
      command.correlationId,
    );
    if (approval.kind !== 'approved') throw new Error('Se esperaba una aprobación tardía');
    expect(store.count()).toBe(1);


    const warn = jest.fn();
    const handler = new ChargeHandler(
      repo,
      {} as unknown as ChargeExecutor,
      { info: jest.fn(), warn },
    );

    await db
      .transaction()
      .execute((trx) =>
        handler.finish(trx, command, {
          chargeId,
          status: 'approved',
          providerChargeId: approval.providerChargeId,
        }),
      );

    const row = await db
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('REJECTED');
    expect(row.rejection_reason).toBe('timeout');
    expect(row.provider_charge_id).toBeNull();
    expect(row.void_requested_at).not.toBeNull();
    expect(row.voided_at).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    const rejected = PaymentRejectedSchema.parse(await result());
    expect(rejected.payload).toMatchObject({ chargeId, reason: 'timeout' });

    await db
      .updateTable('charges')
      .set({ updated_at: new Date(0) })
      .where('id', '=', chargeId)
      .execute();
    await reconciler.runOnce();

    const reconciled = await repo.findByReservation(command.payload.reservationId);
    expect(reconciled).toMatchObject({ status: 'REJECTED', voided_at: expect.any(Date) });
    expect(store.count()).toBe(0);
    await expect(
      gateway.charge(chargeId, command.payload.amount, 'none', command.correlationId),
    ).resolves.toMatchObject({ kind: 'declined', lastError: 'http_409' });
    expect(store.count()).toBe(0);
    expect(await publisher.get(resultQueue, { noAck: true })).toBe(false);
  });
});
