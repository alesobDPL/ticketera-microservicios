import { readConfig } from '../src/config';

const environment = {
  DATABASE_URL: 'postgresql://localhost/pagos_db',
  RABBITMQ_URL: 'amqp://localhost:5672',
  PASARELA_URL: 'http://localhost:4010',
};

describe('Configuración de pagos', () => {
  it.each(Object.keys(environment))('exige %s', (key) => {
    expect(() => readConfig({ ...environment, [key]: undefined })).toThrow(
      `Configuración inválida de pagos en ${key}.`,
    );
  });

  it('aplica los valores por defecto', () => {
    expect(readConfig(environment)).toEqual({
      ...environment,
      PORT: 4003,
      PASARELA_TIMEOUT_MS: 2000,
      OUTBOX_RELAY_INTERVAL_MS: 500,
      OUTBOX_MAX_ATTEMPTS: 10,
      OUTBOX_RELAY_ENABLED: true,
      LOG_LEVEL: 'info',
    });
  });

  it('acepta los valores explícitos y permite apagar el relé', () => {
    expect(
      readConfig({
        ...environment,
        PORT: '4103',
        PASARELA_TIMEOUT_MS: '800',
        OUTBOX_RELAY_INTERVAL_MS: '100',
        OUTBOX_MAX_ATTEMPTS: '5',
        OUTBOX_RELAY_ENABLED: 'false',
        LOG_LEVEL: 'debug',
      }),
    ).toEqual({
      ...environment,
      PORT: 4103,
      PASARELA_TIMEOUT_MS: 800,
      OUTBOX_RELAY_INTERVAL_MS: 100,
      OUTBOX_MAX_ATTEMPTS: 5,
      OUTBOX_RELAY_ENABLED: false,
      LOG_LEVEL: 'debug',
    });
  });

  it.each([
    ['PORT', '65536'],
    ['DATABASE_URL', ' '],
    ['RABBITMQ_URL', ' '],
    ['PASARELA_URL', ' '],
    ['PASARELA_TIMEOUT_MS', '0'],
    ['OUTBOX_RELAY_INTERVAL_MS', '-1'],
    ['OUTBOX_MAX_ATTEMPTS', '0'],
    ['OUTBOX_MAX_ATTEMPTS', '-1'],
    ['OUTBOX_MAX_ATTEMPTS', '1.5'],
    ['OUTBOX_MAX_ATTEMPTS', 'abc'],
    ['OUTBOX_RELAY_ENABLED', '1'],
    ['LOG_LEVEL', 'verbose'],
  ])('rechaza un valor inválido en %s', (key, value) => {
    expect(() => readConfig({ ...environment, [key]: value })).toThrow(
      `Configuración inválida de pagos en ${key}.`,
    );
  });
});
