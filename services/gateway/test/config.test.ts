import { readConfig } from '../src/config';

describe('configuración de gateway', () => {
  const env = {
    DATABASE_URL: 'postgres://gateway:demo@localhost:5432/gateway_db',
    REDIS_URL: 'redis://localhost:6379',
  };

  it('nombra EVENTOS_URL si falta', () => {
    expect(() => readConfig(env)).toThrow('EVENTOS_URL');
  });

  it('aplica los valores por defecto', () => {
    expect(
      readConfig({ ...env, EVENTOS_URL: 'http://localhost:4001' }),
    ).toEqual({
      ...env,
      EVENTOS_URL: 'http://localhost:4001',
      PORT: 4000,
      EVENTOS_TIMEOUT_MS: 2000,
      LOG_LEVEL: 'info',
    });
  });
});
