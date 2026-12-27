import { CircuitBreaker } from '../src/charges/circuit-breaker';

describe('Circuit breaker', () => {
  let time: number;
  let breaker: CircuitBreaker;
  const logger = { info: jest.fn(), warn: jest.fn() };

  beforeEach(() => {
    time = 0;
    jest.clearAllMocks();
    breaker = new CircuitBreaker({ now: () => time, logger });
  });

  function openCircuit() {
    for (let i = 0; i < 4; i++) breaker.recordFailure();
  }

  it('permite llamadas en cerrado y abre con la cuarta falla en 60 s', () => {
    expect(breaker.state()).toBe('closed');
    for (let i = 0; i < 3; i++) {
      expect(breaker.tryAcquire()).toBe(true);
      breaker.recordFailure();
      time += 20_000;
    }
    expect(breaker.state()).toBe('closed');
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordFailure();
    expect(breaker.state()).toBe('open');
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('descarta las fallas de más de 60 s de la ventana deslizante', () => {
    breaker.recordFailure();
    for (time of [20_000, 40_000, 60_001]) breaker.recordFailure();
    expect(breaker.state()).toBe('closed');
    time = 70_000;
    breaker.recordFailure();
    expect(breaker.state()).toBe('open');
  });

  it('borra las fallas tras un éxito en cerrado', () => {
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    breaker.recordSuccess();
    for (let i = 0; i < 3; i++) breaker.recordFailure();
    expect(breaker.state()).toBe('closed');
    breaker.recordFailure();
    expect(breaker.state()).toBe('open');
  });

  it('bloquea durante 15 s y luego permite exactamente una prueba', () => {
    openCircuit();
    time = 14_999;
    expect(breaker.tryAcquire()).toBe(false);
    expect(breaker.state()).toBe('open');
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.state()).toBe('half_open');
    expect(breaker.tryAcquire()).toBe(false);
    time = 29_999;
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('reabre cuando vence una prueba sin resultado y permite otra tras la espera', () => {
    openCircuit();
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);

    time = 30_000;
    expect(breaker.tryAcquire()).toBe(false);
    expect(breaker.state()).toBe('open');
    breaker.recordSuccess();
    time = 44_999;
    expect(breaker.tryAcquire()).toBe(false);
    time = 45_000;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('cierra y limpia la cuenta tras una prueba exitosa', () => {
    openCircuit();
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.state()).toBe('closed');
    for (let i = 0; i < 3; i++) {
      expect(breaker.tryAcquire()).toBe(true);
      breaker.recordFailure();
    }
    expect(breaker.state()).toBe('closed');
  });

  it('reabre otros 15 s desde que falla la prueba', () => {
    openCircuit();
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);
    time = 16_000;
    breaker.recordFailure();
    expect(breaker.state()).toBe('open');
    time = 30_999;
    expect(breaker.tryAcquire()).toBe(false);
    time = 31_000;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.state()).toBe('half_open');
    expect(breaker.tryAcquire()).toBe(false);
  });

  it('registra cada transición de estado una sola vez', () => {
    openCircuit();
    expect(breaker.tryAcquire()).toBe(false);
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.recordFailure();
    time = 30_000;
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();

    expect(logger.warn.mock.calls).toEqual([
      ['Circuito abierto'],
      ['Circuito abierto'],
    ]);
    expect(logger.info.mock.calls).toEqual([
      ['Circuito semiabierto'],
      ['Circuito semiabierto'],
      ['Circuito cerrado'],
    ]);
  });

  it('admite parámetros menores para las pruebas', () => {
    breaker = new CircuitBreaker({
      failureThreshold: 2,
      windowMs: 10,
      openMs: 5,
      now: () => time,
      logger,
    });
    breaker.recordFailure();
    time = 11;
    breaker.recordFailure();
    expect(breaker.state()).toBe('closed');
    breaker.recordFailure();
    expect(breaker.state()).toBe('open');
    time = 15;
    expect(breaker.tryAcquire()).toBe(false);
    time = 16;
    expect(breaker.tryAcquire()).toBe(true);
  });

  it('observedState() pasa a half_open a los 15 s sin cambiar el estado ni gastar la prueba', () => {
    expect(breaker.observedState()).toBe('closed');
    openCircuit();
    time = 14_900;
    expect(breaker.observedState()).toBe('open');
    time = 15_000;
    expect(breaker.observedState()).toBe('half_open');
    expect(breaker.observedState()).toBe('half_open');
    expect(breaker.state()).toBe('open');
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.observedState()).toBe('half_open');
    expect(breaker.state()).toBe('half_open');
  });

  it('avisa cada cambio de estado una sola vez y con el estado ya actualizado', () => {
    const changes: string[][] = [];
    breaker = new CircuitBreaker({
      now: () => time,
      logger,
      onStateChange: (state) => changes.push([state, breaker.state()]),
    });
    openCircuit();
    breaker.recordFailure();
    expect(breaker.tryAcquire()).toBe(false);
    time = 15_000;
    breaker.observedState();
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.recordFailure();
    time = 30_000;
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();
    breaker.recordSuccess();

    expect(changes).toEqual([
      ['open', 'open'],
      ['half_open', 'half_open'],
      ['open', 'open'],
      ['half_open', 'half_open'],
      ['closed', 'closed'],
    ]);
  });

  it('si onStateChange lanza, el circuito sigue funcionando', () => {
    const onStateChange = jest.fn(() => {
      throw new Error('aviso roto');
    });
    breaker = new CircuitBreaker({ now: () => time, logger, onStateChange });
    expect(openCircuit).not.toThrow();
    expect(breaker.state()).toBe('open');
    time = 15_000;
    expect(breaker.tryAcquire()).toBe(true);
    expect(() => breaker.recordSuccess()).not.toThrow();
    expect(breaker.state()).toBe('closed');
    expect(onStateChange).toHaveBeenCalledTimes(3);
  });

  it('sin resetMs sigue semiabierto hasta que alguien lo pruebe', () => {
    openCircuit();
    time = 600_000;
    expect(breaker.observedState()).toBe('half_open');
  });

  describe('con cierre automático (resetMs)', () => {
    const changes: string[] = [];

    beforeEach(() => {
      changes.length = 0;
      breaker = new CircuitBreaker({
        openMs: 15_000,
        resetMs: 60_000,
        now: () => time,
        logger,
        onStateChange: (state) => changes.push(state),
      });
    });

    it('se cierra solo 60 s después de abrirse si nadie lo prueba', () => {
      openCircuit();
      time = 15_000;
      expect(breaker.observedState()).toBe('half_open');
      time = 59_999;
      expect(breaker.observedState()).toBe('half_open');
      time = 60_000;
      expect(breaker.observedState()).toBe('closed');
      expect(breaker.tryAcquire()).toBe(true);
      expect(breaker.state()).toBe('closed');
      // Ya no es una prueba única: deja pasar al siguiente.
      expect(breaker.tryAcquire()).toBe(true);
      expect(changes).toEqual(['open', 'closed']);
    });

    it('tras cerrarse solo hacen falta otras 4 fallas para abrir', () => {
      openCircuit();
      time = 60_000;
      expect(breaker.tryAcquire()).toBe(true);
      for (let i = 0; i < 3; i++) breaker.recordFailure();
      expect(breaker.state()).toBe('closed');
      breaker.recordFailure();
      expect(breaker.state()).toBe('open');
    });

    it('una prueba fallida vuelve a abrir y cuenta los 60 s desde ahí', () => {
      openCircuit();
      time = 20_000;
      expect(breaker.tryAcquire()).toBe(true);
      breaker.recordFailure();
      time = 60_000;
      expect(breaker.observedState()).toBe('half_open');
      time = 79_999;
      expect(breaker.observedState()).toBe('half_open');
      time = 80_000;
      expect(breaker.observedState()).toBe('closed');
      expect(breaker.tryAcquire()).toBe(true);
      expect(breaker.state()).toBe('closed');
    });

    it('no se cierra solo mientras hay una prueba en curso', () => {
      openCircuit();
      time = 55_000;
      expect(breaker.tryAcquire()).toBe(true);
      time = 60_000;
      expect(breaker.observedState()).toBe('half_open');
      expect(breaker.tryAcquire()).toBe(false);
      breaker.recordFailure();
      expect(breaker.state()).toBe('open');
    });

    it('se cierra solo si la prueba quedó sin resultado', () => {
      openCircuit();
      time = 20_000;
      expect(breaker.tryAcquire()).toBe(true);
      time = 60_000;
      expect(breaker.observedState()).toBe('closed');
      expect(breaker.tryAcquire()).toBe(true);
      expect(breaker.state()).toBe('closed');
    });
  });
});
