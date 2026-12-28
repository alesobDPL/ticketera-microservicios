import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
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
  type DemoFault,
  type F3Message,
  type Heartbeat,
  type Trace,
} from '@ticketera/contracts';
import {
  assertTopology,
  buildEnvelope,
  createAmqpConnection,
  createTraceConsumer,
} from '@ticketera/messaging';
import { sql } from 'kysely';
import pino from 'pino';
import { createApp as createPasarelaApp } from '../../pasarela-simulada/src/main';
import { ChargesRepository } from '../src/charges/charges.repository';
import { PasarelaClient } from '../src/charges/pasarela.client';
import { readConfig } from '../src/config';
import { PagosDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { PendingReconciler } from '../src/reconcile/pending.reconciler';

jest.setTimeout(120_000);

const originalEnv = process.env;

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
  read: () => T | Promise<T>,
  description: string,
  timeoutMs = 20_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

interface ChargeIdentity {
  userId: string;
  reservationId: string;
  correlationId: string;
}

describe('Telemetría demo de pagos', () => {
  let postgres: StartedPostgreSqlContainer;
  let rabbit: StartedTestContainer;
  let rabbitUrl: string;
  let broker: ChannelModel;
  let publisher: ConfirmChannel;
  let demoConnection: ReturnType<typeof createAmqpConnection>;
  let consumer: ReturnType<typeof createTraceConsumer>;
  let app: NestExpressApplication | undefined;
  let pasarela: NestExpressApplication | undefined;
  let db: PagosDatabase;
  let resultQueue: string;
  const received: (Trace | Heartbeat)[] = [];
  const logger = pino({ enabled: false });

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
    rabbitUrl = `amqp://${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
    broker = await connect(rabbitUrl);
    publisher = await broker.createConfirmChannel();
    await assertTopology(publisher, {
      service: 'pagos',
      queue: 'commands',
      bindings: [MESSAGE_TYPES.PAYMENTS_CHARGE, MESSAGE_TYPES.PAYMENTS_REFUND],
      prefetch: 1,
    });
    demoConnection = createAmqpConnection({ url: rabbitUrl, logger });
    await demoConnection.connect({ timeout: 10_000 });
    consumer = createTraceConsumer({
      connection: demoConnection,
      logger,
      onMessage: (message) => received.push(message),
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
    if (resultQueue) await publisher.deleteQueue(resultQueue);
    resultQueue = '';
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await consumer?.close();
    await demoConnection?.close();
    await broker?.close();
    await Promise.all([rabbit?.stop(), postgres?.stop()]);
  });

  async function start(
    gatewayEnv: Record<string, string> = {},
    overrides: Record<string, string> = {},
  ) {
    jest.replaceProperty(process, 'env', { ...originalEnv, ...gatewayEnv });
    pasarela = await createPasarelaApp({ PORT: 4013, LOG_LEVEL: 'silent' });
    await pasarela.listen(0, '127.0.0.1');
    app = await createApp(
      readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: rabbitUrl,
        PASARELA_URL: await pasarela.getUrl(),
        PASARELA_TIMEOUT_MS: '200',
        OUTBOX_RELAY_INTERVAL_MS: '25',
        CHARGE_RETRY_BASE_DELAY_MS: '100',
        CIRCUIT_FAILURE_THRESHOLD: '4',
        CIRCUIT_WINDOW_MS: '60000',
        CIRCUIT_OPEN_MS: '3000',
        PENDING_RECONCILE_ENABLED: 'false',
        PENDING_STALE_AFTER_MS: '50',
        LOG_LEVEL: 'silent',
        ...overrides,
      }),
    );
    db = app.get(PagosDatabase);
    await db.deleteFrom('processed_messages').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('refunds').execute();
    await db.deleteFrom('charges').execute();
    received.length = 0;
    await app.init();
    await eventually(
      async () => (await publisher.checkQueue('pagos.commands')).consumerCount,
      'el consumidor',
    );
    // Con un latido recibido, el consumidor de prueba ya está enlazado.
    await eventually(() => heartbeats().length > 0, 'el primer latido');
  }

  function heartbeats(): Heartbeat[] {
    return received.filter(
      (message): message is Heartbeat =>
        message.kind === 'heartbeat' && message.service === 'pagos',
    );
  }

  function traces(correlationId: string): Trace[] {
    return received.filter(
      (message): message is Trace =>
        message.kind === 'trace' && message.correlationId === correlationId,
    );
  }

  function summary(correlationId: string): [string, string][] {
    return traces(correlationId).map((trace) => [trace.status, trace.detail]);
  }

  /** Espera la traza con ese `detail` y deja margen para detectar trazas de más. */
  async function settle(correlationId: string, detail: string | RegExp) {
    await eventually(
      () =>
        traces(correlationId).some((trace) =>
          typeof detail === 'string'
            ? trace.detail === detail
            : detail.test(trace.detail),
        ),
      `la traza ${String(detail)}`,
    );
    await delay(300);
  }

  function expectIdentity(identity: ChargeIdentity) {
    for (const trace of traces(identity.correlationId)) {
      expect(trace).toMatchObject({
        service: 'pagos',
        step: 'pagos',
        userId: identity.userId,
        reservationId: identity.reservationId,
      });
    }
  }

  function chargeCommand(
    demoFault: DemoFault = 'none',
    reservationId: string = randomUUID(),
  ) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_CHARGE,
      correlationId: randomUUID(),
      payload: { reservationId, userId: randomUUID(), amount: 1500, demoFault },
    });
  }

  function refundCommand(reservationId: string) {
    return buildEnvelope({
      type: MESSAGE_TYPES.PAYMENTS_REFUND,
      correlationId: randomUUID(),
      payload: { reservationId },
    });
  }

  function identityOf(
    command: ReturnType<typeof chargeCommand>,
  ): ChargeIdentity {
    const { userId, reservationId } = command.payload as {
      userId: string;
      reservationId: string;
    };
    return { userId, reservationId, correlationId: command.correlationId };
  }

  async function publish(envelope: F3Message) {
    publisher.publish(
      'ticketera',
      envelope.type,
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
    return JSON.parse(message.content.toString()) as { type: string };
  }

  /** Inserta un cobro (y lo registra en la pasarela si queda aprobado). */
  async function insertCharge(
    status: 'PENDING' | 'APPROVED' | 'REJECTED',
  ): Promise<ChargeIdentity & { chargeId: string }> {
    const chargeId = randomUUID();
    const identity = {
      userId: randomUUID(),
      reservationId: randomUUID(),
      correlationId: randomUUID(),
    };
    let providerChargeId: string | null = null;
    if (status === 'APPROVED') {
      const response = await fetch(
        new URL('/charges', await pasarela!.getUrl()),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [IDEMPOTENCY_KEY_HEADER]: chargeId,
          },
          body: JSON.stringify({ amountClp: 1500 }),
        },
      );
      providerChargeId = (
        (await response.json()) as { providerChargeId: string }
      ).providerChargeId;
    }
    await db
      .insertInto('charges')
      .values({
        id: chargeId,
        reservation_id: identity.reservationId,
        user_id: identity.userId,
        amount_clp: 1500,
        status,
        provider_charge_id: providerChargeId,
        rejection_reason: status === 'REJECTED' ? 'timeout' : null,
        void_requested_at: status === 'REJECTED' ? new Date() : null,
        correlation_id: identity.correlationId,
      })
      .execute();
    await db
      .updateTable('charges')
      .set({ updated_at: sql<Date>`now() - interval '1 second'` })
      .where('id', '=', chargeId)
      .execute();
    return { ...identity, chargeId };
  }

  it('publica cada intento lento con su espera y la aprobación (CA7.1)', async () => {
    await start(
      {
        SLOW_ATTEMPT_DELAY_MS: '600',
        SLOW_APPROVE_DELAY_MS: '10',
        SLOW_FAILING_ATTEMPTS: '2',
      },
      { CHARGE_RETRY_BASE_DELAY_MS: '300' },
    );
    const command = chargeCommand('slow');
    await publish(command);
    await settle(command.correlationId, 'Intento 3 de 4: aprobado');

    const emitted = traces(command.correlationId);
    expect(emitted.map((trace) => trace.status)).toEqual([
      'started',
      'retry',
      'retry',
      'ok',
    ]);
    expect(emitted[0].detail).toBe('Cobro iniciado');
    expect(emitted[3].detail).toBe('Intento 3 de 4: aprobado');
    const waits = [1, 2].map((attempt) => {
      const match = new RegExp(
        `^Intento ${attempt} de 4: timeout\\. Reintento en (\\d+,\\d) s$`,
      ).exec(emitted[attempt].detail);
      expect(match).not.toBeNull();
      return Number(match![1].replace(',', '.')) * 1000;
    });
    const gap =
      Date.parse(emitted[2].occurredAt) - Date.parse(emitted[1].occurredAt);
    expect(gap).toBeGreaterThanOrEqual(waits[0]);
    expectIdentity(identityOf(command));
  });

  it('abre el circuito a la vista, rechaza el cobro siguiente y muestra half_open sin otro pago', async () => {
    await start();
    const failing = chargeCommand('fail');
    await publish(failing);
    await settle(failing.correlationId, 'Cobro rechazado: gateway_error');

    const emitted = traces(failing.correlationId);
    expect(emitted.map((trace) => trace.status)).toEqual([
      'started',
      'retry',
      'retry',
      'retry',
      'retry',
      'failed',
    ]);
    for (const attempt of [1, 2, 3]) {
      expect(emitted[attempt].detail).toMatch(
        new RegExp(
          `^Intento ${attempt} de 4: error de la pasarela\\. Reintento en \\d+,\\d s$`,
        ),
      );
    }
    expect(emitted[4].detail).toBe('Intento 4 de 4: error de la pasarela');
    expect(emitted[5].detail).toBe('Cobro rechazado: gateway_error');
    expectIdentity(identityOf(failing));

    const open = await eventually(
      () => heartbeats().find((beat) => beat.breaker === 'open'),
      'el latido con el circuito abierto',
    );
    expect(
      Math.abs(Date.parse(open.occurredAt) - Date.parse(emitted[4].occurredAt)),
    ).toBeLessThan(1_000);
    expect(open).toMatchObject({ health: 'up' });
    expect(open.queueDepth).not.toBeNull();

    const next = chargeCommand('fail');
    await publish(next);
    await settle(
      next.correlationId,
      'Circuito abierto: no se llamó a la pasarela',
    );
    expect(summary(next.correlationId)).toEqual([
      ['started', 'Cobro iniciado'],
      ['failed', 'Circuito abierto: no se llamó a la pasarela'],
    ]);
    expectIdentity(identityOf(next));

    // La vía normal tiene su propio circuito: la compra sin falla se aprueba.
    const normal = chargeCommand('none');
    await publish(normal);
    await settle(normal.correlationId, /^Intento 1 de 4: aprobado$|^Circuito/);
    expect(summary(normal.correlationId)).toEqual([
      ['started', 'Cobro iniciado'],
      ['ok', 'Intento 1 de 4: aprobado'],
    ]);

    await eventually(
      () => heartbeats().some((beat) => beat.breaker === 'half_open'),
      'el latido semiabierto',
      15_000,
    );
  });

  it.each([
    ['timeout', '4'],
    ['circuito abierto a mitad del cobro', '1'],
  ])(
    'un cobro incierto anulado (%s) deja una sola traza final',
    async (_label, threshold) => {
      await start(
        {
          SLOW_ATTEMPT_DELAY_MS: '600',
          SLOW_APPROVE_DELAY_MS: '10',
          SLOW_FAILING_ATTEMPTS: '10',
        },
        { CIRCUIT_FAILURE_THRESHOLD: threshold },
      );
      const command = chargeCommand('slow');
      await publish(command);
      await settle(command.correlationId, 'Cobro anulado en la pasarela');

      const finals = traces(command.correlationId).filter(
        (trace) => trace.status === 'ok' || trace.status === 'failed',
      );
      expect(finals.map((trace) => [trace.status, trace.detail])).toEqual([
        ['failed', 'Cobro anulado en la pasarela'],
      ]);
      expectIdentity(identityOf(command));
    },
  );

  it('una aprobación descartada se publica como rechazo, no como aprobada', async () => {
    await start();
    const charges = app!.get(ChargesRepository);
    const gateway = app!.get(PasarelaClient);
    const original = gateway.charge.bind(gateway);
    jest.spyOn(gateway, 'charge').mockImplementationOnce(async (...args) => {
      const classification = await original(...args);
      await charges.requestVoid(args[0]);
      return classification;
    });

    const command = chargeCommand('none');
    await publish(command);
    await settle(command.correlationId, 'Cobro rechazado: timeout');

    expect(summary(command.correlationId)).toEqual([
      ['started', 'Cobro iniciado'],
      ['failed', 'Cobro rechazado: timeout'],
    ]);
  });

  it('el reembolso publica retry y ok con los datos del cobro, una sola vez', async () => {
    await start();
    const command = chargeCommand('none');
    const identity = identityOf(command);
    await publish(command);
    await settle(command.correlationId, 'Intento 1 de 4: aprobado');
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_APPROVED);

    await publish(refundCommand(identity.reservationId));
    await settle(command.correlationId, 'Cobro reembolsado');
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_REFUNDED);

    // Otros mensajes sobre un cobro cerrado y reembolsado no agregan trazas.
    await publish(refundCommand(identity.reservationId));
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_REFUNDED);
    await publish(chargeCommand('none', identity.reservationId));
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_APPROVED);
    await delay(300);

    expect(summary(command.correlationId)).toEqual([
      ['started', 'Cobro iniciado'],
      ['ok', 'Intento 1 de 4: aprobado'],
      ['retry', 'Reembolso solicitado'],
      ['ok', 'Cobro reembolsado'],
    ]);
    expectIdentity(identity);
    expect(received.filter((message) => message.kind === 'trace')).toHaveLength(
      4,
    );
  });

  it('si el cierre falla dentro de la transacción, la reentrega deja una sola final', async () => {
    await start();
    const charges = app!.get(ChargesRepository);
    const original = charges.finish.bind(charges);
    const finish = jest
      .spyOn(charges, 'finish')
      .mockImplementationOnce(async (trx, value) => {
        await original(trx, value);
        throw new Error('Falla simulada después de cerrar el cobro');
      });

    const command = chargeCommand('none');
    await publish(command);
    await settle(command.correlationId, 'Intento 1 de 4: aprobado');

    expect(finish).toHaveBeenCalledTimes(2);
    expect(summary(command.correlationId)).toEqual([
      ['started', 'Cobro iniciado'],
      ['ok', 'Intento 1 de 4: aprobado'],
    ]);
  });

  it('el reconciliador publica el final de un cobro colgado una sola vez', async () => {
    await start();
    const stale = await insertCharge('PENDING');
    // Ya estaba rechazado: confirmar su anulación no es un cierre nuevo.
    const rejected = await insertCharge('REJECTED');
    const reconciler = app!.get(PendingReconciler);

    await reconciler.runOnce();
    await settle(stale.correlationId, 'Cobro anulado en la pasarela');
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_REJECTED);

    await publish(chargeCommand('none', stale.reservationId));
    expect((await result()).type).toBe(MESSAGE_TYPES.PAYMENT_REJECTED);
    await delay(300);

    expect(summary(stale.correlationId)).toEqual([
      ['failed', 'Cobro anulado en la pasarela'],
    ]);
    expectIdentity(stale);
    expect(traces(rejected.correlationId)).toEqual([]);
    expect(received.filter((message) => message.kind === 'trace')).toHaveLength(
      1,
    );
  });

  it('el reconciliador publica un solo Cobro reembolsado, y sin traza si no puede leer el cobro', async () => {
    await start();

    async function insertStaleRefund() {
      const charge = await insertCharge('APPROVED');
      await db
        .insertInto('refunds')
        .values({
          id: randomUUID(),
          charge_id: charge.chargeId,
          status: 'REQUESTED',
          correlation_id: randomUUID(),
        })
        .execute();
      await db
        .updateTable('refunds')
        .set({ updated_at: sql<Date>`now() - interval '1 second'` })
        .where('charge_id', '=', charge.chargeId)
        .execute();
      return charge;
    }

    const reconciler = app!.get(PendingReconciler);
    const stale = await insertStaleRefund();
    await reconciler.runOnce();
    await settle(stale.correlationId, 'Cobro reembolsado');
    await reconciler.runOnce();
    await delay(300);
    expect(summary(stale.correlationId)).toEqual([['ok', 'Cobro reembolsado']]);
    expectIdentity(stale);

    const unreadable = await insertStaleRefund();
    const lookup = jest
      .spyOn(app!.get(ChargesRepository), 'findByReservation')
      .mockRejectedValueOnce(new Error('Falla simulada de la consulta'));
    await reconciler.runOnce();
    await delay(300);

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(traces(unreadable.correlationId)).toEqual([]);
    const row = await db
      .selectFrom('refunds')
      .select('status')
      .where('charge_id', '=', unreadable.chargeId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('DONE');
  });
});
