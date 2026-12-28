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
      METRICS_PORT: 9464,
      SWEEP_ENABLED: true,
      SWEEP_INTERVAL_MS: 5000,
      PAYMENT_WINDOW_SECONDS: 120,
      GUEST_PURCHASE_TTL_MIN: 30,
      OUTBOX_RELAY_INTERVAL_MS: 500,
      OUTBOX_MAX_ATTEMPTS: 10,
      OUTBOX_RELAY_ENABLED: true,
      LOG_LEVEL: 'info',
      SEATS_PER_IP_MAX: 0,
    });
  });

  it('acepta la configuración explícita y permite apagar el barrido', () => {
    expect(
      readConfig({
        ...environment,
        PORT: '4102',
        METRICS_PORT: '9564',
        SWEEP_ENABLED: 'false',
        SWEEP_INTERVAL_MS: '250',
        PAYMENT_WINDOW_SECONDS: '90',
        GUEST_PURCHASE_TTL_MIN: '45',
        RABBITMQ_URL: 'amqp://localhost:5672',
        OUTBOX_RELAY_ENABLED: 'false',
        OUTBOX_RELAY_INTERVAL_MS: '250',
        OUTBOX_MAX_ATTEMPTS: '5',
        LOG_LEVEL: 'debug',
        SEATS_PER_IP_MAX: '36',
      }),
    ).toEqual({
      ...environment,
      PORT: 4102,
      METRICS_PORT: 9564,
      SWEEP_ENABLED: false,
      SWEEP_INTERVAL_MS: 250,
      PAYMENT_WINDOW_SECONDS: 90,
      GUEST_PURCHASE_TTL_MIN: 45,
      RABBITMQ_URL: 'amqp://localhost:5672',
      OUTBOX_RELAY_ENABLED: false,
      OUTBOX_RELAY_INTERVAL_MS: 250,
      OUTBOX_MAX_ATTEMPTS: 5,
      LOG_LEVEL: 'debug',
      SEATS_PER_IP_MAX: 36,
    });
  });

  it('acepta GUEST_PURCHASE_TTL_MIN en 0 para desactivar el barrido demo', () => {
    expect(
      readConfig({ ...environment, GUEST_PURCHASE_TTL_MIN: '0' }),
    ).toMatchObject({ GUEST_PURCHASE_TTL_MIN: 0 });
  });

  it.each([
    ['PORT', '65536'],
    ['METRICS_PORT', '0'],
    ['METRICS_PORT', '65536'],
    ['METRICS_PORT', '1.5'],
    ['METRICS_PORT', 'abc'],
    ['REDIS_URL', ' '],
    ['SEED_FILE', ' '],
    ['SWEEP_ENABLED', '1'],
    ['SWEEP_INTERVAL_MS', '0'],
    ['PAYMENT_WINDOW_SECONDS', '0'],
    ['PAYMENT_WINDOW_SECONDS', '-1'],
    ['PAYMENT_WINDOW_SECONDS', '1.5'],
    ['PAYMENT_WINDOW_SECONDS', 'abc'],
    ['GUEST_PURCHASE_TTL_MIN', '-1'],
    ['GUEST_PURCHASE_TTL_MIN', '1.5'],
    ['RABBITMQ_URL', ' '],
    ['OUTBOX_RELAY_ENABLED', '1'],
    ['OUTBOX_RELAY_INTERVAL_MS', '0'],
    ['OUTBOX_MAX_ATTEMPTS', '0'],
    ['OUTBOX_MAX_ATTEMPTS', '-1'],
    ['OUTBOX_MAX_ATTEMPTS', '1.5'],
    ['OUTBOX_MAX_ATTEMPTS', 'abc'],
    ['LOG_LEVEL', 'verbose'],
    ['SEATS_PER_IP_MAX', ''],
    ['SEATS_PER_IP_MAX', ' '],
    ['SEATS_PER_IP_MAX', '-1'],
    ['SEATS_PER_IP_MAX', '1.5'],
    ['SEATS_PER_IP_MAX', '1e3'],
    ['SEATS_PER_IP_MAX', 'abc'],
    ['SEATS_PER_IP_MAX', '9007199254740993'],
  ])('rechaza un valor inválido en %s', (key, value) => {
    expect(() => readConfig({ ...environment, [key]: value })).toThrow(
      `Configuración inválida de reservas en ${key}.`,
    );
  });
});
