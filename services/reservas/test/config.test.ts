import { readConfig } from '../src/config';

const environment = {
  DATABASE_URL: 'postgresql://localhost/reservas_db',
  REDIS_URL: 'redis://localhost:6379',
  SEED_FILE: 'infra/seed/catalog.json',
};

describe('Configuración de reservas', () => {
  it('identifica la variable obligatoria que falta', () => {
    expect(() =>
      readConfig({ ...environment, DATABASE_URL: undefined }),
    ).toThrow('Configuración inválida de reservas en DATABASE_URL.');
  });

  it('aplica los valores por defecto', () => {
    expect(readConfig(environment)).toEqual({
      ...environment,
      PORT: 4002,
      SWEEP_ENABLED: true,
      SWEEP_INTERVAL_MS: 5000,
      PAYMENT_WINDOW_SECONDS: 120,
      LOG_LEVEL: 'info',
    });
  });

  it('acepta la configuración explícita y permite apagar el barrido', () => {
    expect(
      readConfig({
        ...environment,
        PORT: '4102',
        SWEEP_ENABLED: 'false',
        SWEEP_INTERVAL_MS: '250',
        PAYMENT_WINDOW_SECONDS: '90',
        LOG_LEVEL: 'debug',
      }),
    ).toEqual({
      ...environment,
      PORT: 4102,
      SWEEP_ENABLED: false,
      SWEEP_INTERVAL_MS: 250,
      PAYMENT_WINDOW_SECONDS: 90,
      LOG_LEVEL: 'debug',
    });
  });

  it.each([
    ['PORT', '65536'],
    ['REDIS_URL', ' '],
    ['SEED_FILE', ' '],
    ['SWEEP_ENABLED', '1'],
    ['SWEEP_INTERVAL_MS', '0'],
    ['PAYMENT_WINDOW_SECONDS', '0'],
    ['PAYMENT_WINDOW_SECONDS', '-1'],
    ['PAYMENT_WINDOW_SECONDS', '1.5'],
    ['PAYMENT_WINDOW_SECONDS', 'abc'],
    ['LOG_LEVEL', 'verbose'],
  ])('rechaza un valor inválido en %s', (key, value) => {
    expect(() => readConfig({ ...environment, [key]: value })).toThrow(
      `Configuración inválida de reservas en ${key}.`,
    );
  });
});
