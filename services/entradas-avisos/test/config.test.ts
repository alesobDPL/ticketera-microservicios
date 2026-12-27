import { readConfig } from '../src/config';

const environment = {
  DATABASE_URL: 'postgresql://entradas:example@localhost/entradas_db',
  RABBITMQ_URL: 'amqp://localhost:5672',
  SMTP_URL: 'smtp://localhost:1025',
  TICKET_HMAC_SECRET: 'x'.repeat(32),
};

describe('Configuración de entradas y avisos', () => {
  it.each(Object.keys(environment))('exige %s sin revelar el entorno', (key) => {
    expect(() => readConfig({ ...environment, [key]: undefined })).toThrow(
      /^Configuración inválida de entradas-avisos en [A-Z_]+\.$/,
    );
    expect(() => readConfig({ ...environment, [key]: undefined })).toThrow(
      `Configuración inválida de entradas-avisos en ${key}.`,
    );
  });

  it('aplica los valores por defecto', () => {
    expect(readConfig(environment)).toEqual({
      ...environment,
      PORT: 4004,
      METRICS_PORT: 9464,
      MAIL_FROM: 'Ticketera <entradas@demo.local>',
      NOTIFY_INTERVAL_MS: 500,
      LOG_LEVEL: 'info',
    });
  });

  it('acepta los valores explícitos', () => {
    expect(
      readConfig({
        ...environment,
        PORT: '4104',
        METRICS_PORT: '9564',
        MAIL_FROM: 'Entradas <tickets@demo.local>',
        NOTIFY_INTERVAL_MS: '100',
        LOG_LEVEL: 'debug',
      }),
    ).toEqual({
      ...environment,
      PORT: 4104,
      METRICS_PORT: 9564,
      MAIL_FROM: 'Entradas <tickets@demo.local>',
      NOTIFY_INTERVAL_MS: 100,
      LOG_LEVEL: 'debug',
    });
  });

  it.each([
    ['PORT', '65536'],
    ['METRICS_PORT', '0'],
    ['METRICS_PORT', '65536'],
    ['METRICS_PORT', '1.5'],
    ['DATABASE_URL', ' '],
    ['RABBITMQ_URL', ' '],
    ['SMTP_URL', 'sin-url'],
    ['MAIL_FROM', ' '],
    ['TICKET_HMAC_SECRET', 'x'.repeat(31)],
    ['NOTIFY_INTERVAL_MS', '0'],
    ['LOG_LEVEL', 'verbose'],
  ])('rechaza un valor inválido en %s', (key, value) => {
    expect(() => readConfig({ ...environment, [key]: value })).toThrow(
      `Configuración inválida de entradas-avisos en ${key}.`,
    );
  });
});
