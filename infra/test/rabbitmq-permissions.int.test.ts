import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { assertTopology } from '../../packages/messaging/src/topology';

const SETUP_SCRIPT = resolve(__dirname, '../rabbitmq/setup.mjs');
const ADMIN = { user: 'admin', password: 'testadmin' };
const PASSWORDS = {
  GATEWAY_MQ_PASSWORD: 'testgateway1',
  EVENTOS_MQ_PASSWORD: 'testeventos2',
  RESERVAS_MQ_PASSWORD: 'testreservas3',
  PAGOS_MQ_PASSWORD: 'testpagos4',
  ENTRADAS_MQ_PASSWORD: 'testentradas5',
  PASARELA_MQ_PASSWORD: 'testpasarela6',
};
const SERVICE_PASSWORDS = {
  gateway: PASSWORDS.GATEWAY_MQ_PASSWORD,
  eventos: PASSWORDS.EVENTOS_MQ_PASSWORD,
  reservas: PASSWORDS.RESERVAS_MQ_PASSWORD,
  pagos: PASSWORDS.PAGOS_MQ_PASSWORD,
  'entradas-avisos': PASSWORDS.ENTRADAS_MQ_PASSWORD,
  'pasarela-simulada': PASSWORDS.PASARELA_MQ_PASSWORD,
};
type Service = keyof typeof SERVICE_PASSWORDS;

// Las mismas colas y claves que declara cada servicio.
const CONSUMED_QUEUES: { service: Service; queue: string; bindings: string[] }[] = [
  {
    service: 'reservas',
    queue: 'events',
    bindings: ['payment.approved', 'payment.rejected', 'payment.refunded'],
  },
  { service: 'pagos', queue: 'commands', bindings: ['payments.charge', 'payments.refund'] },
  { service: 'pagos', queue: 'demo', bindings: ['payments.charge.demo'] },
  {
    service: 'entradas-avisos',
    queue: 'events',
    bindings: ['reservation.confirmed', 'reservation.demo_expired'],
  },
];

describe('Permisos de RabbitMQ por servicio', () => {
  let rabbit: StartedTestContainer;
  const open: ChannelModel[] = [];
  let snapshotAfterFirstRun: unknown;

  const apiUrl = () => `http://${rabbit.getHost()}:${rabbit.getMappedPort(15672)}`;

  function runSetup(overrides: Record<string, string | undefined> = {}) {
    return promisify(execFile)(process.execPath, [SETUP_SCRIPT], {
      env: {
        PATH: process.env.PATH,
        RABBITMQ_API_URL: apiUrl(),
        RABBITMQ_USER: ADMIN.user,
        RABBITMQ_PASSWORD: ADMIN.password,
        ...PASSWORDS,
        ...overrides,
      },
      timeout: 90_000,
    });
  }

  function api(path: string, user = ADMIN.user, password = ADMIN.password) {
    const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    return fetch(`${apiUrl()}/api/${path}`, { headers: { authorization } });
  }

  async function snapshot() {
    const [users, permissions, topics] = await Promise.all(
      ['users', 'permissions', 'topic-permissions'].map(
        async (path) => (await (await api(path)).json()) as Record<string, string>[],
      ),
    );
    const sorted = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
    return {
      // El hash de la contraseña cambia en cada corrida: no se compara.
      users: sorted(users.map(({ name, tags }) => ({ name, tags }))),
      permissions: sorted(permissions),
      topics: sorted(topics),
    };
  }

  async function connectAs(service: Service, password: string = SERVICE_PASSWORDS[service]) {
    const connection = await connect(
      `amqp://${service}:${password}@${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`,
    );
    connection.on('error', () => undefined);
    open.push(connection);
    return connection;
  }

  /** Corre `operation` en un canal propio y falla con el error con que el broker lo cierre. */
  async function attempt(
    service: Service,
    operation: (channel: ConfirmChannel) => unknown,
  ): Promise<void> {
    const channel = await (await connectAs(service)).createConfirmChannel();
    let closedWith: Error | undefined;
    channel.on('error', (err: Error) => {
      closedWith = err;
    });
    try {
      await operation(channel);
      await channel.waitForConfirms();
    } catch (err) {
      throw closedWith ?? err;
    }
  }

  const publish =
    (exchange: string, routingKey: string) =>
    (channel: ConfirmChannel): void => {
      channel.publish(exchange, routingKey, Buffer.from('{}'));
    };

  beforeAll(async () => {
    rabbit = await new GenericContainer('rabbitmq:4-management-alpine')
      .withEnvironment({
        RABBITMQ_DEFAULT_USER: ADMIN.user,
        RABBITMQ_DEFAULT_PASS: ADMIN.password,
      })
      .withExposedPorts(5672, 15672)
      .withWaitStrategy(Wait.forLogMessage(/Server startup complete/))
      .withStartupTimeout(180_000)
      .start();

    await runSetup();
    snapshotAfterFirstRun = await snapshot();
    await runSetup();

    for (const { service, queue, bindings } of CONSUMED_QUEUES) {
      await attempt(service, (channel) =>
        assertTopology(channel, { service, queue, bindings, prefetch: 1 }),
      );
    }
  }, 300_000);

  afterAll(async () => {
    await Promise.allSettled(open.map((connection) => connection.close()));
    await rabbit?.stop();
  }, 60_000);

  it('se puede repetir sin efectos', async () => {
    expect(await snapshot()).toEqual(snapshotAfterFirstRun);
  });

  it('crea un usuario por servicio sin acceso a la administración', async () => {
    const users = (await (await api('users')).json()) as { name: string; tags: string[] }[];
    for (const [service, password] of Object.entries(SERVICE_PASSWORDS)) {
      expect(users.find(({ name }) => name === service)?.tags).toEqual([]);
      expect((await api('overview', service, password)).status).toBe(401);
    }
  });

  it('rechaza una contraseña equivocada', async () => {
    await expect(connectAs('pagos', 'otracontrasena')).rejects.toThrow(/403/);
  });

  it.each(Object.keys(PASSWORDS))('termina con código 1 y nombra %s si falta', async (variable) => {
    const failure = await runSetup({ [variable]: undefined }).then(
      () => null,
      (err: { code: number; stdout: string; stderr: string }) => err,
    );

    expect(failure?.code).toBe(1);
    expect(failure?.stderr).toContain(variable);
    for (const password of [ADMIN.password, ...Object.values(PASSWORDS)]) {
      expect(`${failure?.stdout}${failure?.stderr}`).not.toContain(password);
    }
  });

  it('rechaza una contraseña que rompería la URL, sin mostrarla', async () => {
    const failure = await runSetup({ PAGOS_MQ_PASSWORD: 'secreto@con:signos' }).then(
      () => null,
      (err: { code: number; stdout: string; stderr: string }) => err,
    );

    expect(failure?.code).toBe(1);
    expect(failure?.stderr).toContain('PAGOS_MQ_PASSWORD');
    expect(`${failure?.stdout}${failure?.stderr}`).not.toContain('secreto@con:signos');
  });

  describe('lo que cada servicio necesita', () => {
    it.each([
      ['reservas', 'payments.charge', 'pagos.commands'],
      ['reservas', 'payments.refund', 'pagos.commands'],
      ['reservas', 'payments.charge.demo', 'pagos.demo'],
      ['reservas', 'reservation.confirmed', 'entradas-avisos.events'],
      ['reservas', 'reservation.demo_expired', 'entradas-avisos.events'],
      ['pagos', 'payment.approved', 'reservas.events'],
      ['pagos', 'payment.rejected', 'reservas.events'],
      ['pagos', 'payment.refunded', 'reservas.events'],
    ] as const)('%s publica %s y llega a %s', async (publisher, routingKey, queue) => {
      await attempt(publisher, async (channel) => {
        await channel.assertExchange('ticketera', 'topic', { durable: true });
        publish('ticketera', routingKey)(channel);
      });

      const consumer = queue.slice(0, queue.indexOf('.')) as Service;
      await attempt(consumer, async (channel) => {
        const received = new Promise<string>((done) => {
          void channel.consume(queue, (message) => {
            if (!message) return;
            channel.ack(message);
            done(message.fields.routingKey);
          });
        });
        expect(await received).toBe(routingKey);
        await channel.close();
      }).catch((err: Error) => {
        // El canal ya se cerró a propósito para soltar el consumidor.
        if (!/clos/i.test(err.message)) throw err;
      });
    });

    it.each(['reservation.cancelled', 'reservation.expired'])(
      'reservas publica %s, que hoy no consume nadie',
      async (routingKey) => {
        await expect(attempt('reservas', publish('ticketera', routingKey))).resolves.toBeUndefined();
      },
    );

    it.each([
      ['reservas', ['reservas.events']],
      ['pagos', ['pagos.commands', 'pagos.demo']],
      ['entradas-avisos', ['entradas-avisos.events']],
    ] as const)('%s mide la profundidad de sus colas', async (service, queues) => {
      for (const queue of queues) {
        await expect(
          attempt(service, (channel) => channel.checkQueue(queue)),
        ).resolves.toBeUndefined();
      }
    });

    it.each(['eventos', 'reservas', 'pagos', 'entradas-avisos', 'pasarela-simulada'] as const)(
      'gateway recibe la traza y el latido de %s en una cola temporal',
      async (service) => {
        const received: string[] = [];
        const gateway = await (await connectAs('gateway')).createChannel();
        await gateway.assertExchange('demo.traces', 'topic', { durable: false });
        const { queue } = await gateway.assertQueue('', {
          exclusive: true,
          autoDelete: true,
          arguments: { 'x-max-length': 1_000 },
        });
        await gateway.bindQueue(queue, 'demo.traces', '#');
        const both = new Promise<void>((done) => {
          void gateway.consume(
            queue,
            (message) => {
              if (message) received.push(message.fields.routingKey);
              if (received.length === 2) done();
            },
            { noAck: true },
          );
        });

        await attempt(service, async (channel) => {
          await channel.assertExchange('demo.traces', 'topic', { durable: false });
          publish('demo.traces', `trace.${service}`)(channel);
          publish('demo.traces', `heartbeat.${service}`)(channel);
        });
        await both;

        expect(received).toEqual([`trace.${service}`, `heartbeat.${service}`]);
        await gateway.close();
      },
    );
  });

  describe('lo que se rechaza con 403', () => {
    it.each([
      // Publicar en el bus lo que es de otro.
      ['gateway', 'ticketera', 'payment.approved'],
      ['eventos', 'ticketera', 'payment.approved'],
      ['pasarela-simulada', 'ticketera', 'payment.approved'],
      ['entradas-avisos', 'ticketera', 'reservation.confirmed'],
      ['reservas', 'ticketera', 'payment.approved'],
      ['pagos', 'ticketera', 'payments.charge'],
      ['pagos', 'ticketera', 'reservation.confirmed'],
      // Suplantar la telemetría de otro, o publicarla sin tener ninguna.
      ['eventos', 'demo.traces', 'heartbeat.pagos'],
      ['pasarela-simulada', 'demo.traces', 'trace.pagos'],
      ['reservas', 'demo.traces', 'heartbeat.gateway'],
      ['pagos', 'demo.traces', 'trace.reservas'],
      ['entradas-avisos', 'demo.traces', 'heartbeat.eventos'],
      ['gateway', 'demo.traces', 'heartbeat.gateway'],
      // Entrar directo a una cola ajena por el exchange por defecto.
      ['gateway', '', 'reservas.events'],
      ['entradas-avisos', '', 'pagos.commands'],
      ['reservas', '', 'entradas-avisos.events'],
      ['pagos', '', 'reservas.events'],
    ] as const)('%s no publica en "%s" con la clave %s', async (service, exchange, routingKey) => {
      await expect(attempt(service, publish(exchange, routingKey))).rejects.toMatchObject({
        code: 403,
      });
    });

    it.each([
      ['pasarela-simulada', 'pagos.commands'],
      ['gateway', 'reservas.events'],
      ['eventos', 'pagos.demo'],
      ['reservas', 'pagos.commands'],
      ['pagos', 'reservas.events'],
      ['entradas-avisos', 'reservas.events'],
    ] as const)('%s no consume %s', async (service, queue) => {
      await expect(
        attempt(service, (channel) => channel.consume(queue, () => undefined)),
      ).rejects.toMatchObject({ code: 403 });
    });

    it.each([
      ['reservas', 'reservas.events', 'payments.charge'],
      ['pagos', 'pagos.commands', 'payment.approved'],
      ['entradas-avisos', 'entradas-avisos.events', 'payment.approved'],
      ['reservas', 'reservas.events', '#'],
    ] as const)('%s no liga su cola %s a la clave %s', async (service, queue, routingKey) => {
      await expect(
        attempt(service, (channel) => channel.bindQueue(queue, 'ticketera', routingKey)),
      ).rejects.toMatchObject({ code: 403 });
    });

    // Sin escritura en `ticketera` tampoco hay rodeos para meter mensajes en él.
    it('entradas-avisos no enlaza un exchange propio hacia ticketera', async () => {
      await expect(
        attempt('entradas-avisos', async (channel) => {
          await channel.assertExchange('entradas-avisos.puente', 'fanout', { autoDelete: true });
          await channel.bindExchange('ticketera', 'entradas-avisos.puente', '');
        }),
      ).rejects.toMatchObject({ code: 403 });
    });

    it.each(['entradas-avisos', 'reservas', 'pagos'] as const)(
      '%s no desvía sus mensajes muertos a ticketera con la clave de otro',
      async (service) => {
        const forged = service === 'reservas' ? 'payment.approved' : 'reservation.confirmed';
        await expect(
          attempt(service, (channel) =>
            channel.assertQueue(`${service}.trampa`, {
              deadLetterExchange: 'ticketera',
              deadLetterRoutingKey: forged,
              messageTtl: 0,
            }),
          ),
        ).rejects.toMatchObject({ code: 403 });
      },
    );

    it.each(['eventos', 'pasarela-simulada'] as const)(
      '%s no escucha la telemetría de los demás',
      async (service) => {
        await expect(
          attempt(service, (channel) => channel.assertQueue('', { exclusive: true })),
        ).rejects.toMatchObject({ code: 403 });
      },
    );

    it.each([
      ['gateway', 'ticketera'],
      ['eventos', 'ticketera'],
      ['pasarela-simulada', 'ticketera'],
      ['gateway', 'intruso'],
      ['pagos', 'reservas.dlx'],
    ] as const)('%s no declara el exchange %s', async (service, exchange) => {
      await expect(
        attempt(service, (channel) => channel.assertExchange(exchange, 'topic', { durable: true })),
      ).rejects.toMatchObject({ code: 403 });
    });
  });
});
