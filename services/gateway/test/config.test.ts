import { readConfig } from '../src/config';

describe('configuración de gateway', () => {
  const env = {
    DATABASE_URL: 'postgres://gateway:demo@localhost:5432/gateway_db',
    REDIS_URL: 'redis://localhost:6379',
    RESERVAS_URL: 'http://localhost:4002',
    ENTRADAS_AVISOS_URL: 'http://localhost:4004',
    JWT_SECRET: 'clave-de-prueba-de-al-menos-32-caracteres',
  };

  it('nombra EVENTOS_URL si falta', () => {
    expect(() => readConfig(env)).toThrow('EVENTOS_URL');
  });

  it('nombra ENTRADAS_AVISOS_URL si falta', () => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        ENTRADAS_AVISOS_URL: undefined,
      }),
    ).toThrow('ENTRADAS_AVISOS_URL');
  });

  it('aplica los valores por defecto', () => {
    expect(
      readConfig({ ...env, EVENTOS_URL: 'http://localhost:4001' }),
    ).toEqual({
      ...env,
      EVENTOS_URL: 'http://localhost:4001',
      PORT: 4000,
      EVENTOS_TIMEOUT_MS: 2000,
      RESERVAS_TIMEOUT_MS: 3000,
      ENTRADAS_AVISOS_TIMEOUT_MS: 3000,
      LOG_LEVEL: 'info',
      COOKIE_SECURE: false,
      FIXED_LOGIN_ENABLED: false,
      LOAD_USERS_COUNT: 0,
      TRUST_PROXY: false,
      RATE_LIMIT_GUEST: '5/600',
      RATE_LIMIT_LOGIN: '10/300',
      RATE_LIMIT_WRITE: '30/60',
      RATE_LIMIT_READ: '300/60',
      RATE_LIMIT_DEMO: '10/60',
      RATE_LIMIT_WRITE_GLOBAL: '0',
      RATE_LIMIT_GUEST_DAILY: '0',
      RATE_LIMIT_WRITE_IP: '0',
      DEMO_FAULT_CHARGE_COOLDOWN_SECONDS: 10,
      METRICS_PORT: 9464,
      DEMO_STREAM_MAX_AGE_SECONDS: 900,
      DEMO_STREAMS_MAX: 200,
      DEMO_STREAMS_PER_IP: 30,
    });
  });

  it('permite cambiar la vida máxima y los topes de los streams', () => {
    const config = readConfig({
      ...env,
      EVENTOS_URL: 'http://localhost:4001',
      DEMO_STREAM_MAX_AGE_SECONDS: '60',
      DEMO_STREAMS_MAX: '10',
      DEMO_STREAMS_PER_IP: '2',
    });
    expect(config.DEMO_STREAM_MAX_AGE_SECONDS).toBe(60);
    expect(config.DEMO_STREAMS_MAX).toBe(10);
    expect(config.DEMO_STREAMS_PER_IP).toBe(2);
  });

  it('permite apagar el enfriamiento de cobros y cambiar el puerto de métricas', () => {
    const config = readConfig({
      ...env,
      EVENTOS_URL: 'http://localhost:4001',
      DEMO_FAULT_CHARGE_COOLDOWN_SECONDS: '0',
      METRICS_PORT: '9500',
    });
    expect(config.DEMO_FAULT_CHARGE_COOLDOWN_SECONDS).toBe(0);
    expect(config.METRICS_PORT).toBe(9500);
  });

  it.each([
    ['DEMO_FAULT_CHARGE_COOLDOWN_SECONDS', '-1'],
    ['DEMO_FAULT_CHARGE_COOLDOWN_SECONDS', '1.5'],
    ['DEMO_FAULT_CHARGE_COOLDOWN_SECONDS', 'abc'],
    ['METRICS_PORT', '0'],
    ['METRICS_PORT', '65536'],
    ['METRICS_PORT', 'abc'],
    ['DEMO_STREAM_MAX_AGE_SECONDS', '0'],
    ['DEMO_STREAM_MAX_AGE_SECONDS', '1.5'],
    // Más de lo que admite un temporizador de Node: cerraría al instante.
    ['DEMO_STREAM_MAX_AGE_SECONDS', '2147484'],
    ['DEMO_STREAMS_MAX', '0'],
    ['DEMO_STREAMS_MAX', 'abc'],
    ['DEMO_STREAMS_PER_IP', '0'],
    ['DEMO_STREAMS_PER_IP', '-1'],
  ])('rechaza %s=%s', (variable, value) => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        [variable]: value,
      }),
    ).toThrow(variable);
  });

  it('arranca sin RABBITMQ_URL y acepta una válida', () => {
    const base = { ...env, EVENTOS_URL: 'http://localhost:4001' };
    expect(readConfig(base).RABBITMQ_URL).toBeUndefined();
    expect(
      readConfig({ ...base, RABBITMQ_URL: 'amqp://localhost:5672' })
        .RABBITMQ_URL,
    ).toBe('amqp://localhost:5672');
  });

  it('rechaza RABBITMQ_URL vacía', () => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        RABBITMQ_URL: '',
      }),
    ).toThrow('RABBITMQ_URL');
  });

  it.each(['abc', '0/60', '10/0', ''])(
    'rechaza RATE_LIMIT_DEMO=%s',
    (limit) => {
      expect(() =>
        readConfig({
          ...env,
          EVENTOS_URL: 'http://localhost:4001',
          RATE_LIMIT_DEMO: limit,
        }),
      ).toThrow('RATE_LIMIT_DEMO');
    },
  );

  it('acepta los topes globales y diarios o su apagado', () => {
    const base = { ...env, EVENTOS_URL: 'http://localhost:4001' };
    expect(
      readConfig({
        ...base,
        RATE_LIMIT_WRITE_GLOBAL: '600/60',
        RATE_LIMIT_GUEST_DAILY: '30/86400',
        RATE_LIMIT_WRITE_IP: '120/60',
      }),
    ).toMatchObject({
      RATE_LIMIT_WRITE_GLOBAL: '600/60',
      RATE_LIMIT_GUEST_DAILY: '30/86400',
      RATE_LIMIT_WRITE_IP: '120/60',
    });
    expect(
      readConfig({
        ...base,
        RATE_LIMIT_WRITE_GLOBAL: '0',
        RATE_LIMIT_GUEST_DAILY: '0',
        RATE_LIMIT_WRITE_IP: '0',
      }),
    ).toMatchObject({
      RATE_LIMIT_WRITE_GLOBAL: '0',
      RATE_LIMIT_GUEST_DAILY: '0',
      RATE_LIMIT_WRITE_IP: '0',
    });
  });

  it.each(
    [
      'RATE_LIMIT_WRITE_GLOBAL',
      'RATE_LIMIT_GUEST_DAILY',
      'RATE_LIMIT_WRITE_IP',
    ].flatMap((variable) =>
      ['', 'abc', '00', '600', '0/60', '10/0', '-1', ' 0'].map(
        (value) => [variable, value] as const,
      ),
    ),
  )('rechaza %s=%j', (variable, value) => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        [variable]: value,
      }),
    ).toThrow(variable);
  });

  it('permite configurar el timeout de entradas', () => {
    expect(
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        ENTRADAS_AVISOS_TIMEOUT_MS: '1500',
      }).ENTRADAS_AVISOS_TIMEOUT_MS,
    ).toBe(1500);
  });

  it('rechaza un JWT_SECRET corto', () => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        JWT_SECRET: 'corto',
      }),
    ).toThrow('JWT_SECRET');
  });

  it('exige ambas contraseñas con el login fijo encendido', () => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        FIXED_LOGIN_ENABLED: 'true',
      }),
    ).toThrow('FIXED_USER_1_PASSWORD, FIXED_USER_2_PASSWORD');
  });

  it('exige la contraseña de carga cuando se configuran usuarios de carga', () => {
    expect(() =>
      readConfig({
        ...env,
        EVENTOS_URL: 'http://localhost:4001',
        LOAD_USERS_COUNT: '3',
      }),
    ).toThrow('LOAD_USERS_PASSWORD');
  });

  it.each(['abc', '0/60', '5/0', '1.5/60'])(
    'rechaza RATE_LIMIT_READ=%s',
    (limit) => {
      expect(() =>
        readConfig({
          ...env,
          EVENTOS_URL: 'http://localhost:4001',
          RATE_LIMIT_READ: limit,
        }),
      ).toThrow('RATE_LIMIT_READ');
    },
  );
});
