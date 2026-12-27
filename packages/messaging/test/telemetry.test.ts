import { randomUUID } from 'node:crypto';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import type { Channel } from 'amqplib';
import pino from 'pino';
import {
  createDemoTelemetry, createTraceConsumer, type HeartbeatReading, type TraceInput,
} from '../src';

function makeChannel(): ChannelWrapper {
  return {
    publish: jest.fn().mockResolvedValue(true),
    on: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    checkQueue: jest.fn(),
  } as unknown as ChannelWrapper;
}

function makeConnection(channel: ChannelWrapper, connected = true): AmqpConnectionManager {
  return {
    isConnected: jest.fn().mockReturnValue(connected),
    createChannel: jest.fn().mockReturnValue(channel),
  } as unknown as AmqpConnectionManager;
}

const baseTraceInput: TraceInput = {
  correlationId: randomUUID(),
  userId: randomUUID(),
  step: 'reservas',
  status: 'ok',
  detail: 'detalle de prueba',
};

const okReading: HeartbeatReading = { health: 'up', breaker: 'closed' };

describe('createDemoTelemetry', () => {
  const logger = pino({ enabled: false });

  it('con conexión nula, trace() no llama a publish ni lanza en 1000 llamadas', () => {
    const telemetry = createDemoTelemetry({
      connection: null,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger,
      heartbeat: { read: () => Promise.resolve(okReading) },
    });

    expect(() => {
      for (let i = 0; i < 1000; i += 1) telemetry.trace(baseTraceInput);
    }).not.toThrow();
  });

  it('con conexión desconectada, trace() no llama a publish ni lanza en 1000 llamadas', () => {
    const channel = makeChannel();
    const connection = makeConnection(channel, false);
    const telemetry = createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger,
      heartbeat: { read: () => Promise.resolve(okReading) },
    });

    expect(() => {
      for (let i = 0; i < 1000; i += 1) telemetry.trace(baseTraceInput);
    }).not.toThrow();
    expect(channel.publish).not.toHaveBeenCalled();
  });

  it('un publish rechazado no produce un unhandledRejection', async () => {
    const channel = makeChannel();
    (channel.publish as jest.Mock).mockRejectedValue(new Error('fallo de publicación'));
    const connection = makeConnection(channel);
    const onUnhandledRejection = jest.fn();
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const telemetry = createDemoTelemetry({
        connection,
        service: 'reservas',
        instanceId: 'instancia-1',
        logger,
        heartbeat: { read: () => Promise.resolve(okReading) },
      });
      telemetry.trace(baseTraceInput);
      // Deja correr el microtask queue para que el rechazo se procese.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(onUnhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('trunca detail a 500 caracteres', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    const telemetry = createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger,
      heartbeat: { read: () => Promise.resolve(okReading) },
    });

    telemetry.trace({ ...baseTraceInput, detail: 'x'.repeat(600) });

    expect(channel.publish).toHaveBeenCalledTimes(1);
    const [, , content] = (channel.publish as jest.Mock).mock.calls[0];
    const body = JSON.parse((content as Buffer).toString());
    expect(body.detail).toHaveLength(500);
  });

  it('descarta una entrada que no cumple el esquema y lo registra con debug', () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    const debug = jest.fn();
    const telemetry = createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger: { warn: jest.fn(), debug },
      heartbeat: { read: () => Promise.resolve(okReading) },
    });

    telemetry.trace({ ...baseTraceInput, userId: 'no-es-un-uuid' });

    expect(channel.publish).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalled();
  });

  it('si read() del latido lanza, publica un latido con health degraded', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    const telemetry = createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger,
      heartbeat: { read: () => Promise.reject(new Error('no se pudo leer la salud')) },
    });

    telemetry.beat();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(channel.publish).toHaveBeenCalledTimes(1);
    const [, routingKey, content] = (channel.publish as jest.Mock).mock.calls[0];
    expect(routingKey).toBe('heartbeat.reservas');
    const body = JSON.parse((content as Buffer).toString());
    expect(body.health).toBe('degraded');
  });

  it('no dispara latidos solapados si read() es lento', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    let resolveRead: (reading: HeartbeatReading) => void = () => {};
    const read = jest.fn(() => new Promise<HeartbeatReading>((resolve) => { resolveRead = resolve; }));
    const telemetry = createDemoTelemetry({
      connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger,
      heartbeat: { read },
    });

    telemetry.beat();
    telemetry.beat();
    telemetry.beat();
    expect(read).toHaveBeenCalledTimes(1);

    resolveRead(okReading);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(channel.publish).toHaveBeenCalledTimes(1);
  });

  it('tras stop() no se emiten más latidos', async () => {
    jest.useFakeTimers();
    try {
      const channel = makeChannel();
      const connection = makeConnection(channel);
      const telemetry = createDemoTelemetry({
        connection,
        service: 'reservas',
        instanceId: 'instancia-1',
        logger,
        heartbeat: { intervalMs: 1_000, read: () => Promise.resolve(okReading) },
      });

      telemetry.start();
      await jest.advanceTimersByTimeAsync(0);
      expect(channel.publish).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1_000);
      expect(channel.publish).toHaveBeenCalledTimes(2);

      await telemetry.stop();

      await jest.advanceTimersByTimeAsync(5_000);
      expect(channel.publish).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  async function flush(): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }

  function setup(options: {
    connection: AmqpConnectionManager | null;
    read?: () => Promise<HeartbeatReading>;
    intervalMs?: number;
    queue?: string | string[];
  }) {
    const warn = jest.fn();
    const telemetry = createDemoTelemetry({
      connection: options.connection,
      service: 'reservas',
      instanceId: 'instancia-1',
      logger: { warn, debug: jest.fn() },
      heartbeat: {
        intervalMs: options.intervalMs,
        queue: options.queue,
        read: options.read ?? (() => Promise.resolve(okReading)),
      },
    });
    return { telemetry, warn };
  }

  it.each([
    ['nula', false],
    ['desconectada', true],
  ])('con conexión %s, 1000 trace() y varios latidos registran como mucho un warn', async (_label, hasConnection) => {
    const channel = makeChannel();
    const connection = hasConnection ? makeConnection(channel, false) : null;
    const { telemetry, warn } = setup({ connection, read: () => Promise.reject(new Error('sin salud')) });

    for (let i = 0; i < 1000; i += 1) telemetry.trace(baseTraceInput);
    for (let i = 0; i < 3; i += 1) {
      telemetry.beat();
      await flush();
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(channel.publish).not.toHaveBeenCalled();
  });

  it('tras volver a publicar con conexión, la siguiente caída avisa otra vez', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel, false);
    const isConnected = connection.isConnected as jest.Mock;
    const { telemetry, warn } = setup({ connection });

    for (let i = 0; i < 3; i += 1) telemetry.trace(baseTraceInput);
    expect(warn).toHaveBeenCalledTimes(1);

    isConnected.mockReturnValue(true);
    telemetry.trace(baseTraceInput);
    await flush();

    isConnected.mockReturnValue(false);
    for (let i = 0; i < 3; i += 1) telemetry.trace(baseTraceInput);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('1000 publicaciones rechazadas registran como mucho un warn', async () => {
    const channel = makeChannel();
    (channel.publish as jest.Mock).mockRejectedValue(new Error('timeout'));
    const { telemetry, warn } = setup({ connection: makeConnection(channel) });

    for (let i = 0; i < 1000; i += 1) telemetry.trace(baseTraceInput);
    await flush();
    telemetry.trace(baseTraceInput);
    await flush();

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('el canal publicador fija publishTimeout de 5000 ms', () => {
    const connection = makeConnection(makeChannel());
    const { telemetry } = setup({ connection });

    telemetry.trace(baseTraceInput);

    expect(connection.createChannel).toHaveBeenCalledWith(expect.objectContaining({ publishTimeout: 5_000 }));
  });

  it('si read() no resuelve, el latido sale degraded, los siguientes continúan y stop() resuelve', async () => {
    jest.useFakeTimers();
    try {
      const channel = makeChannel();
      const read = jest.fn(() => new Promise<HeartbeatReading>(() => {}));
      const { telemetry } = setup({ connection: makeConnection(channel), read, intervalMs: 1_000 });

      telemetry.start();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(channel.publish).toHaveBeenCalledTimes(1);
      const [, , content] = (channel.publish as jest.Mock).mock.calls[0];
      expect(JSON.parse((content as Buffer).toString()).health).toBe('degraded');

      await jest.advanceTimersByTimeAsync(3_000);
      expect((channel.publish as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(2);

      let stopped = false;
      void telemetry.stop().then(() => { stopped = true; });
      await jest.advanceTimersByTimeAsync(1_000);
      expect(stopped).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('después de stop(), trace() y beat() no hacen nada ni abren canales', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    const read = jest.fn(() => Promise.resolve(okReading));
    const { telemetry } = setup({ connection, read, queue: 'cola' });

    await telemetry.stop();
    telemetry.trace(baseTraceInput);
    telemetry.beat();
    telemetry.start();
    await flush();
    await telemetry.stop();

    expect(connection.createChannel).not.toHaveBeenCalled();
    expect(channel.publish).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('un latido en curso al llamar a stop() no publica ni abre canales', async () => {
    const channel = makeChannel();
    const connection = makeConnection(channel);
    let resolveRead: (reading: HeartbeatReading) => void = () => {};
    const read = () => new Promise<HeartbeatReading>((resolve) => { resolveRead = resolve; });
    const { telemetry } = setup({ connection, read, queue: 'cola' });

    telemetry.beat();
    const stopping = telemetry.stop();
    resolveRead(okReading);
    await stopping;

    expect(connection.createChannel).not.toHaveBeenCalled();
    expect(channel.publish).not.toHaveBeenCalled();
  });

  it('un beat() pedido con otro latido en curso produce exactamente un latido más, con una lectura nueva', async () => {
    const channel = makeChannel();
    let resolveFirst: (reading: HeartbeatReading) => void = () => {};
    const read = jest.fn<Promise<HeartbeatReading>, []>()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValue({ health: 'up', breaker: 'open' });
    const { telemetry } = setup({ connection: makeConnection(channel), read });

    telemetry.beat();
    telemetry.beat();
    telemetry.beat();
    telemetry.beat();
    expect(read).toHaveBeenCalledTimes(1);

    resolveFirst({ health: 'up', breaker: 'closed' });
    await flush();
    await flush();

    const breakers = (channel.publish as jest.Mock).mock.calls
      .map(([, , content]) => JSON.parse((content as Buffer).toString()).breaker);
    expect(breakers).toEqual(['closed', 'open']);
    expect(read).toHaveBeenCalledTimes(2);
    await telemetry.stop();
  });

  it('los intervalos cumplidos durante un latido lento no dejan otro pendiente', async () => {
    jest.useFakeTimers();
    try {
      const channel = makeChannel();
      // La sonda de la cola no responde: cada latido dura 1500 ms, más que varios intervalos.
      (channel.checkQueue as jest.Mock).mockReturnValue(new Promise(() => {}));
      const read = jest.fn(() => Promise.resolve(okReading));
      const { telemetry } = setup({
        connection: makeConnection(channel), read, intervalMs: 400, queue: 'cola',
      });

      telemetry.start();
      await jest.advanceTimersByTimeAsync(1_550);
      expect(read).toHaveBeenCalledTimes(1);
      expect(channel.publish).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(100);
      expect(read).toHaveBeenCalledTimes(2);

      const stopping = telemetry.stop();
      await jest.advanceTimersByTimeAsync(2_000);
      await stopping;
    } finally {
      jest.useRealTimers();
    }
  });

  function publishedDepth(channel: ChannelWrapper): unknown {
    const [, , content] = (channel.publish as jest.Mock).mock.calls[0];
    return JSON.parse((content as Buffer).toString()).queueDepth;
  }

  it('con dos colas, queueDepth es la suma', async () => {
    const channel = makeChannel();
    const depths: Record<string, number> = { 'pagos.commands': 3, 'pagos.demo': 4 };
    (channel.checkQueue as jest.Mock).mockImplementation(
      (queue: string) => Promise.resolve({ messageCount: depths[queue] }),
    );
    const { telemetry } = setup({ connection: makeConnection(channel), queue: ['pagos.commands', 'pagos.demo'] });

    telemetry.beat();
    await flush();

    expect(publishedDepth(channel)).toBe(7);
    await telemetry.stop();
  });

  it.each(['pagos.commands', 'pagos.demo'])('con dos colas, queueDepth es null si falla la lectura de %s', async (broken) => {
    const channel = makeChannel();
    (channel.checkQueue as jest.Mock).mockImplementation((queue: string) => (queue === broken
      ? Promise.reject(new Error('cola inexistente'))
      : Promise.resolve({ messageCount: 3 })));
    const { telemetry } = setup({ connection: makeConnection(channel), queue: ['pagos.commands', 'pagos.demo'] });

    telemetry.beat();
    await flush();

    expect(publishedDepth(channel)).toBeNull();
    await telemetry.stop();
  });

  it('si la primera cola responde fuera de plazo, no sondea la segunda', async () => {
    jest.useFakeTimers();
    try {
      const channel = makeChannel();
      let resolveFirst: (result: { messageCount: number }) => void = () => {};
      (channel.checkQueue as jest.Mock).mockImplementation(
        () => new Promise((resolve) => { resolveFirst = resolve; }),
      );
      const { telemetry } = setup({ connection: makeConnection(channel), queue: ['pagos.commands', 'pagos.demo'] });

      telemetry.beat();
      await jest.advanceTimersByTimeAsync(1_500);
      expect(publishedDepth(channel)).toBeNull();

      await telemetry.stop();
      resolveFirst({ messageCount: 1 });
      await jest.advanceTimersByTimeAsync(0);
      expect(channel.checkQueue).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stop() descarta el latido pendiente: no publica ni vuelve a leer', async () => {
    const channel = makeChannel();
    let resolveRead: (reading: HeartbeatReading) => void = () => {};
    const read = jest.fn(() => new Promise<HeartbeatReading>((resolve) => { resolveRead = resolve; }));
    const { telemetry } = setup({ connection: makeConnection(channel), read });

    telemetry.beat();
    telemetry.beat();
    const stopping = telemetry.stop();
    resolveRead(okReading);
    await stopping;
    await flush();

    expect(channel.publish).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('createTraceConsumer', () => {
  it('declara la cola con x-max-length 1000, también tras reconectar', async () => {
    const connection = makeConnection(makeChannel());
    createTraceConsumer({ connection, logger: pino({ enabled: false }), onMessage: jest.fn() });
    const [options] = (connection.createChannel as jest.Mock).mock.calls[0] as [
      { setup(channel: Channel): Promise<void> },
    ];
    const channel = {
      assertExchange: jest.fn(),
      assertQueue: jest.fn().mockResolvedValue({ queue: 'amq.gen-prueba' }),
      bindQueue: jest.fn(),
      consume: jest.fn(),
    };

    // amqp-connection-manager vuelve a ejecutar setup en cada reconexión.
    await options.setup(channel as unknown as Channel);
    await options.setup(channel as unknown as Channel);

    const declaration = ['', { exclusive: true, autoDelete: true, arguments: { 'x-max-length': 1000 } }];
    expect(channel.assertQueue.mock.calls).toEqual([declaration, declaration]);
  });
});
