import { readConfig } from '../src/config';

const environment = {
  DATABASE_URL: 'postgresql://eventos:demo@localhost:5433/eventos_db',
  SEED_FILE: 'infra/seed/catalog.json',
};

describe('Configuración de eventos', () => {
  it('identifica DATABASE_URL cuando falta', () => {
    expect(() => readConfig({ SEED_FILE: environment.SEED_FILE })).toThrow(
      'DATABASE_URL',
    );
  });

  it('identifica SEED_FILE cuando falta', () => {
    expect(() =>
      readConfig({ DATABASE_URL: environment.DATABASE_URL }),
    ).toThrow('SEED_FILE');
  });

  it('aplica los valores por defecto', () => {
    expect(readConfig(environment)).toEqual({
      ...environment,
      PORT: 4001,
      METRICS_PORT: 9464,
      MIGRATE_ON_START: true,
      SEED_ON_START: true,
      LOG_LEVEL: 'info',
    });
  });

  it('interpreta los interruptores false y el puerto configurado', () => {
    expect(
      readConfig({
        ...environment,
        PORT: '4500',
        METRICS_PORT: '9564',
        MIGRATE_ON_START: 'false',
        SEED_ON_START: 'false',
        LOG_LEVEL: 'warn',
      }),
    ).toEqual({
      ...environment,
      PORT: 4500,
      METRICS_PORT: 9564,
      MIGRATE_ON_START: false,
      SEED_ON_START: false,
      LOG_LEVEL: 'warn',
    });
  });

  it.each(['0', '65536', '1.5', 'abc'])(
    'rechaza el puerto de métricas %s',
    (METRICS_PORT) => {
      expect(() => readConfig({ ...environment, METRICS_PORT })).toThrow(
        'METRICS_PORT',
      );
    },
  );

  it('arranca sin RABBITMQ_URL y la lee cuando está', () => {
    expect(readConfig(environment).RABBITMQ_URL).toBeUndefined();
    expect(
      readConfig({ ...environment, RABBITMQ_URL: 'amqp://localhost:5672' })
        .RABBITMQ_URL,
    ).toBe('amqp://localhost:5672');
  });

  it('rechaza una RABBITMQ_URL vacía', () => {
    expect(() => readConfig({ ...environment, RABBITMQ_URL: '' })).toThrow(
      'RABBITMQ_URL',
    );
  });
});
