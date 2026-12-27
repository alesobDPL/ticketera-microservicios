import { readConfig } from '../src/config';

describe('Configuración de la pasarela simulada', () => {
  it('usa el puerto, nivel de log y parámetros de lentitud por defecto', () => {
    expect(readConfig({})).toEqual({
      PORT: 4010,
      METRICS_PORT: 9464,
      LOG_LEVEL: 'info',
      SLOW_ATTEMPT_DELAY_MS: 3000,
      SLOW_APPROVE_DELAY_MS: 1500,
      SLOW_FAILING_ATTEMPTS: 2,
    });
  });

  it('lee el puerto y el nivel de log del entorno', () => {
    expect(
      readConfig({ PORT: '4020', METRICS_PORT: '9564', LOG_LEVEL: 'warn' }),
    ).toEqual({
      PORT: 4020,
      METRICS_PORT: 9564,
      LOG_LEVEL: 'warn',
      SLOW_ATTEMPT_DELAY_MS: 3000,
      SLOW_APPROVE_DELAY_MS: 1500,
      SLOW_FAILING_ATTEMPTS: 2,
    });
  });

  it('lee los parámetros de lentitud del entorno', () => {
    expect(
      readConfig({
        SLOW_ATTEMPT_DELAY_MS: '300',
        SLOW_APPROVE_DELAY_MS: '100',
        SLOW_FAILING_ATTEMPTS: '3',
      }),
    ).toMatchObject({
      SLOW_ATTEMPT_DELAY_MS: 300,
      SLOW_APPROVE_DELAY_MS: 100,
      SLOW_FAILING_ATTEMPTS: 3,
    });
  });

  it.each([
    'SLOW_ATTEMPT_DELAY_MS',
    'SLOW_APPROVE_DELAY_MS',
    'SLOW_FAILING_ATTEMPTS',
  ])('rechaza los valores inválidos de %s', (field) => {
    for (const value of ['0', '-1', '1.5', 'abc']) {
      expect(() => readConfig({ [field]: value })).toThrow(field);
    }
  });

  it.each(['0', '65536', '1.5', 'abc'])('rechaza el puerto %s', (PORT) => {
    expect(() => readConfig({ PORT })).toThrow('PORT');
  });

  it.each(['0', '65536', '1.5', 'abc'])(
    'rechaza el puerto de métricas %s',
    (METRICS_PORT) => {
      expect(() => readConfig({ METRICS_PORT })).toThrow('METRICS_PORT');
    },
  );

  it('rechaza un nivel de log inválido', () => {
    expect(() => readConfig({ LOG_LEVEL: 'invalid' })).toThrow('LOG_LEVEL');
  });

  it('arranca sin RABBITMQ_URL y la lee cuando está', () => {
    expect(readConfig({}).RABBITMQ_URL).toBeUndefined();
    expect(
      readConfig({ RABBITMQ_URL: 'amqp://localhost:5672' }).RABBITMQ_URL,
    ).toBe('amqp://localhost:5672');
  });

  it('rechaza una RABBITMQ_URL vacía', () => {
    expect(() => readConfig({ RABBITMQ_URL: '' })).toThrow('RABBITMQ_URL');
  });
});
