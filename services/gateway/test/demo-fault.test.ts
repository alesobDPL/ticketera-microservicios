import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import type { PinoLogger } from 'nestjs-pino';
import { readConfig } from '../src/config';
import { DemoFaultReader } from '../src/demo/demo-fault.reader';

jest.mock('ioredis');

describe('modo de falla de demo', () => {
  const userId = randomUUID();
  const get = jest.fn<Promise<string | null>, [string]>();
  const set = jest.fn<Promise<'OK'>, [string, string, 'EX', number]>();
  const del = jest.fn<Promise<number>, [string]>();
  const ttl = jest.fn<Promise<number>, [string]>();
  const disconnect = jest.fn();
  const warn = jest.fn();
  let reader: DemoFaultReader;

  beforeEach(() => {
    jest.clearAllMocks();
    get.mockReset();
    set.mockReset().mockResolvedValue('OK');
    del.mockReset().mockResolvedValue(1);
    ttl.mockReset();
    jest
      .mocked(Redis)
      .mockReturnValue({ get, set, del, ttl, disconnect } as unknown as Redis);
    const config = readConfig({
      DATABASE_URL: 'postgres://gateway:demo@127.0.0.1:5432/gateway_db',
      REDIS_URL: 'redis://127.0.0.1:6379',
      EVENTOS_URL: 'http://127.0.0.1:4001',
      RESERVAS_URL: 'http://127.0.0.1:4002',
      ENTRADAS_AVISOS_URL: 'http://127.0.0.1:4003',
      JWT_SECRET: 'clave-exclusiva-de-pruebas-del-modo-de-falla',
    });
    reader = new DemoFaultReader(config, { warn } as unknown as PinoLogger);
  });

  afterEach(() => {
    reader.onModuleDestroy();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it.each([
    [null, 'none'],
    ['none', 'none'],
    ['fail', 'fail'],
    ['slow', 'slow'],
    ['desconocido', 'none'],
  ])('interpreta el valor %s de Redis como %s', async (value, expected) => {
    get.mockResolvedValue(value);
    await expect(reader.read(userId)).resolves.toBe(expected);
    expect(get).toHaveBeenCalledWith(`demo:fault:${userId}`);
    expect(warn).not.toHaveBeenCalled();
  });

  it('devuelve none y registra un warn si Redis falla', async () => {
    get.mockRejectedValue(new Error('Redis no disponible'));
    await expect(reader.read(userId)).resolves.toBe('none');
    expect(get).toHaveBeenCalledWith(`demo:fault:${userId}`);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(['fail', 'slow'] as const)(
    'write(%s) guarda la falla 120 s',
    async (mode) => {
      await expect(reader.write(userId, mode)).resolves.toEqual({
        mode,
        secondsLeft: 120,
      });
      expect(set).toHaveBeenCalledWith(`demo:fault:${userId}`, mode, 'EX', 120);
      expect(del).not.toHaveBeenCalled();
    },
  );

  it('write(none) borra la clave', async () => {
    await expect(reader.write(userId, 'none')).resolves.toEqual({
      mode: 'none',
      secondsLeft: 0,
    });
    expect(del).toHaveBeenCalledWith(`demo:fault:${userId}`);
    expect(set).not.toHaveBeenCalled();
  });

  it.each(['fail', 'none'] as const)(
    'write(%s) con Redis caído falla',
    async (mode) => {
      set.mockRejectedValue(new Error('Redis no disponible'));
      del.mockRejectedValue(new Error('Redis no disponible'));
      await expect(reader.write(userId, mode)).rejects.toThrow(
        'Redis no disponible',
      );
    },
  );

  it.each([
    ['con 37 s', 37, { mode: 'fail', secondsLeft: 37 }],
    ['sin vencimiento', -1, { mode: 'fail', secondsLeft: 120 }],
    ['vencida entre las dos lecturas', -2, { mode: 'none', secondsLeft: 0 }],
  ])('state de una clave %s', async (_case, remaining, expected) => {
    get.mockResolvedValue('fail');
    ttl.mockResolvedValue(remaining);
    await expect(reader.state(userId)).resolves.toEqual(expected);
    expect(ttl).toHaveBeenCalledWith(`demo:fault:${userId}`);
  });

  it.each([null, 'none', 'desconocido'])(
    'state con el valor %s da none',
    async (value) => {
      get.mockResolvedValue(value);
      await expect(reader.state(userId)).resolves.toEqual({
        mode: 'none',
        secondsLeft: 0,
      });
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('state da none y avisa si Redis falla', async () => {
    get.mockRejectedValue(new Error('Redis no disponible'));
    await expect(reader.state(userId)).resolves.toEqual({
      mode: 'none',
      secondsLeft: 0,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
