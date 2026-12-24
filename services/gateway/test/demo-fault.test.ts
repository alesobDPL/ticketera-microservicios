import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import type { PinoLogger } from 'nestjs-pino';
import { readConfig } from '../src/config';
import { DemoFaultReader } from '../src/demo/demo-fault.reader';

jest.mock('ioredis');

describe('modo de falla de demo', () => {
  const userId = randomUUID();
  const get = jest.fn<Promise<string | null>, [string]>();
  const disconnect = jest.fn();
  const warn = jest.fn();
  let reader: DemoFaultReader;

  beforeEach(() => {
    jest.clearAllMocks();
    get.mockReset();
    jest.mocked(Redis).mockReturnValue({ get, disconnect } as unknown as Redis);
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
});
