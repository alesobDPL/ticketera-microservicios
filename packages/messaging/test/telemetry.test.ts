import { randomUUID } from 'node:crypto';
import type { AmqpConnectionManager, ChannelWrapper } from 'amqp-connection-manager';
import pino from 'pino';
import { createDemoTelemetry, type HeartbeatReading, type TraceInput } from '../src';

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
});
