import { randomUUID } from 'node:crypto';
import {
  DemoStateSchema,
  DemoStreamEventSchema,
  type DemoStreamEvent,
  type Heartbeat,
  type ServiceName,
  type Trace,
} from '@ticketera/contracts';
import {
  DemoHub,
  DemoHubCapacityError,
  DemoHubClosedError,
  DemoStreamLimitError,
} from '../src/demo/demo-hub';

const remoteServices: ServiceName[] = [
  'eventos',
  'reservas',
  'pagos',
  'entradas-avisos',
  'pasarela-simulada',
];
const userA = randomUUID();
const userB = randomUUID();

function heartbeat(
  service: ServiceName,
  overrides: Partial<Heartbeat> = {},
): Heartbeat {
  return {
    kind: 'heartbeat',
    service,
    instanceId: `${service}-1`,
    health: 'up',
    breaker: null,
    queueDepth: null,
    // Muy antiguo a propósito: la antigüedad se mide desde la recepción.
    occurredAt: '2020-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function trace(userId: string, detail = 'Retención creada'): Trace {
  return {
    kind: 'trace',
    correlationId: randomUUID(),
    userId,
    service: 'reservas',
    step: 'reservas',
    status: 'ok',
    detail,
    occurredAt: new Date().toISOString(),
  };
}

function setup(
  options: {
    connected?: boolean;
    staleAfterMs?: number;
    maxStreams?: number;
    maxStreamsPerIp?: number;
  } = {},
) {
  let time = 1_000_000;
  const hub = new DemoHub({
    now: () => time,
    maxStreams: options.maxStreams ?? 200,
    maxStreamsPerIp: options.maxStreamsPerIp ?? 30,
    ...(options.staleAfterMs ? { staleAfterMs: options.staleAfterMs } : {}),
  });
  if (options.connected ?? true) hub.setBroker(true);
  return {
    hub,
    advance(ms: number) {
      time += ms;
    },
    rows(service: ServiceName) {
      return hub.state().services.filter((row) => row.service === service);
    },
  };
}

function subscribe(hub: DemoHub, userId: string, ip = '10.0.0.1') {
  const events: DemoStreamEvent[] = [];
  const unsubscribe = hub.subscribe({ userId, ip }, (event) =>
    events.push(event),
  );
  const traces = () =>
    events.flatMap((event) => (event.type === 'trace' ? [event.trace] : []));
  return { events, traces, unsubscribe };
}

const unknownRow = (service: ServiceName) => ({
  service,
  instanceId: null,
  health: 'unknown',
  breaker: null,
  queueDepth: null,
});

describe('DemoHub: estado de los servicios', () => {
  it('antes de cualquier latido lista gateway y los 5 remotos como unknown, en orden', () => {
    const { hub } = setup();
    const state = hub.state();
    expect(state.services).toEqual(
      (['gateway', ...remoteServices] as ServiceName[]).map(unknownRow),
    );
    expect(state.rabbitmq).toEqual({ health: 'up', queueDepth: null });
    expect(DemoStateSchema.parse(state)).toEqual(state);
  });

  it('empieza con el broker caído', () => {
    const { hub } = setup({ connected: false });
    expect(hub.state().rabbitmq).toEqual({ health: 'down', queueDepth: null });
  });

  it('deja un latido como llegó y a los 15 s lo da por caído', () => {
    const { hub, advance, rows } = setup();
    hub.accept(
      heartbeat('pagos', {
        health: 'degraded',
        breaker: 'open',
        queueDepth: 4,
      }),
    );
    expect(rows('pagos')).toEqual([
      {
        service: 'pagos',
        instanceId: 'pagos-1',
        health: 'degraded',
        breaker: 'open',
        queueDepth: 4,
      },
    ]);

    advance(14_999);
    expect(rows('pagos')[0].health).toBe('degraded');
    advance(1);
    expect(rows('pagos')).toEqual([
      {
        service: 'pagos',
        instanceId: 'pagos-1',
        health: 'down',
        breaker: null,
        queueDepth: null,
      },
    ]);
    expect(hub.state().rabbitmq.queueDepth).toBeNull();
  });

  it('respeta staleAfterMs', () => {
    const { hub, advance, rows } = setup({ staleAfterMs: 1_000 });
    hub.accept(heartbeat('eventos'));
    advance(1_000);
    expect(rows('eventos')[0].health).toBe('down');
  });

  it('oculta el circuito y la cola de un servicio que se declara caído', () => {
    const { hub, rows } = setup();
    hub.accept(
      heartbeat('pagos', { health: 'down', breaker: 'open', queueDepth: 2 }),
    );
    expect(rows('pagos')[0]).toMatchObject({
      health: 'down',
      breaker: null,
      queueDepth: null,
    });
  });

  it('da una fila por instancia de pagos, cada una con su circuito', () => {
    const { hub, rows } = setup();
    hub.accept(heartbeat('pagos', { instanceId: 'b', breaker: 'open' }));
    hub.accept(heartbeat('pagos', { instanceId: 'a', breaker: 'closed' }));
    expect(
      rows('pagos').map(({ instanceId, breaker }) => [instanceId, breaker]),
    ).toEqual([
      ['a', 'closed'],
      ['b', 'open'],
    ]);
  });

  it('quita a los 60 s una instancia muerta si la otra vive', () => {
    const { hub, advance, rows } = setup();
    hub.accept(heartbeat('pagos', { instanceId: 'vieja' }));
    hub.accept(heartbeat('pagos', { instanceId: 'viva' }));
    for (let elapsed = 0; elapsed < 55_000; elapsed += 5_000) {
      advance(5_000);
      hub.accept(heartbeat('pagos', { instanceId: 'viva' }));
    }
    expect(rows('pagos').map((row) => row.instanceId)).toEqual([
      'vieja',
      'viva',
    ]);
    advance(5_000);
    hub.accept(heartbeat('pagos', { instanceId: 'viva' }));
    expect(rows('pagos').map((row) => row.instanceId)).toEqual(['viva']);
  });

  it('conserva la única instancia aunque muera, y de varias muertas la del último latido', () => {
    const { hub, advance, rows } = setup();
    hub.accept(heartbeat('eventos'));
    hub.accept(heartbeat('pagos', { instanceId: 'primera' }));
    advance(1_000);
    hub.accept(heartbeat('pagos', { instanceId: 'ultima' }));
    advance(120_000);
    expect(rows('eventos')).toEqual([
      {
        service: 'eventos',
        instanceId: 'eventos-1',
        health: 'down',
        breaker: null,
        queueDepth: null,
      },
    ]);
    expect(rows('pagos').map((row) => row.instanceId)).toEqual(['ultima']);
  });

  it('ignora los latidos que se presentan como gateway: su fila sale de setSelf', () => {
    const { hub, rows } = setup();
    hub.accept(heartbeat('gateway'));
    expect(rows('gateway')).toEqual([unknownRow('gateway')]);
    hub.setSelf('degraded');
    expect(rows('gateway')).toEqual([
      { ...unknownRow('gateway'), health: 'degraded' },
    ]);
    hub.accept(heartbeat('gateway', { health: 'down' }));
    expect(rows('gateway')[0].health).toBe('degraded');
  });

  it('con el broker caído marca rabbitmq down y los remotos unknown, no down', () => {
    const { hub, advance, rows } = setup();
    hub.setSelf('up');
    for (const service of remoteServices)
      hub.accept(heartbeat(service, { queueDepth: 1, breaker: 'closed' }));
    hub.setBroker(false);
    advance(60_000);
    expect(hub.state().rabbitmq).toEqual({ health: 'down', queueDepth: null });
    for (const service of remoteServices) {
      expect(rows(service)).toEqual([
        { ...unknownRow(service), instanceId: `${service}-1` },
      ]);
    }
    expect(rows('gateway')[0].health).toBe('up');
  });

  it('al reconectar cuenta los 15 s desde la reconexión', () => {
    const { hub, advance, rows } = setup();
    hub.accept(heartbeat('reservas'));
    hub.accept(heartbeat('pagos'));
    hub.setBroker(false);
    advance(40_000);
    hub.setBroker(true);
    hub.accept(heartbeat('pagos'));
    expect(rows('reservas')[0].health).toBe('unknown');
    expect(rows('pagos')[0].health).toBe('up');
    advance(14_999);
    expect(rows('reservas')[0].health).toBe('unknown');
    advance(1);
    expect(rows('reservas')[0].health).toBe('down');
  });

  it('deja unknown a un servicio sin latido nuevo aunque la reconexión sea inmediata', () => {
    const { hub, advance, rows } = setup();
    hub.accept(heartbeat('reservas'));
    hub.setBroker(false);
    hub.setBroker(true);
    expect(rows('reservas')[0].health).toBe('unknown');
    advance(15_000);
    expect(rows('reservas')[0].health).toBe('down');
  });

  it('suma la cola de cada servicio una sola vez, con su lectura más reciente', () => {
    const { hub, advance } = setup();
    hub.accept(heartbeat('reservas', { queueDepth: 3 }));
    hub.accept(heartbeat('pagos', { instanceId: 'a', queueDepth: 10 }));
    advance(1_000);
    hub.accept(heartbeat('pagos', { instanceId: 'b', queueDepth: 7 }));
    hub.accept(heartbeat('eventos'));
    expect(hub.state().rabbitmq.queueDepth).toBe(10);
  });

  it('da 0 en la cola si las colas conocidas están vacías', () => {
    const { hub } = setup();
    hub.accept(heartbeat('reservas', { queueDepth: 0 }));
    expect(hub.state().rabbitmq.queueDepth).toBe(0);
  });
});

describe('DemoHub: trazas y suscriptores', () => {
  it('entrega una traza solo a su usuario, con un id', () => {
    const { hub } = setup();
    const a = subscribe(hub, userA);
    const b = subscribe(hub, userB);
    const sent = trace(userA);
    hub.accept(sent);
    expect(a.traces()).toEqual([{ ...sent, id: expect.any(String) }]);
    expect(DemoStreamEventSchema.parse(a.events[0])).toEqual(a.events[0]);
    expect(b.events).toEqual([]);
  });

  it('da las recientes en orden y con el mismo id a quien se suscribe después', () => {
    const { hub } = setup();
    const live = subscribe(hub, userA);
    hub.accept(trace(userA, 'primera'));
    hub.accept(trace(userA, 'segunda'));
    const late = subscribe(hub, userA);
    expect(late.traces()).toEqual(live.traces());
    expect(late.traces().map((entry) => entry.detail)).toEqual([
      'primera',
      'segunda',
    ]);
  });

  it('no da a B las recientes de A', () => {
    const { hub } = setup();
    hub.accept(trace(userA));
    expect(subscribe(hub, userB).events).toEqual([]);
  });

  it('guarda 100 trazas: la 101 desplaza a la primera', () => {
    const { hub } = setup();
    for (let i = 1; i <= 101; i++) hub.accept(trace(userA, `traza ${i}`));
    const details = subscribe(hub, userA)
      .traces()
      .map((entry) => entry.detail);
    expect(details).toHaveLength(100);
    expect(details[0]).toBe('traza 2');
    expect(details[99]).toBe('traza 101');
  });

  it('olvida las trazas a los 10 min', () => {
    const { hub, advance } = setup();
    hub.accept(trace(userA, 'vieja'));
    advance(60_000);
    hub.accept(trace(userA, 'nueva'));
    advance(9 * 60_000);
    expect(
      subscribe(hub, userA)
        .traces()
        .map((entry) => entry.detail),
    ).toEqual(['nueva']);
    advance(60_000);
    expect(subscribe(hub, userA).events).toEqual([]);
  });

  it('avisa la falla solo a los suscriptores de su usuario', () => {
    const { hub } = setup();
    const a = subscribe(hub, userA);
    const b = subscribe(hub, userB);
    hub.notifyFault(userA, { mode: 'fail', secondsLeft: 120 });
    expect(a.events).toEqual([
      { type: 'fault', fault: { mode: 'fail', secondsLeft: 120 } },
    ]);
    expect(b.events).toEqual([]);
  });

  it('rechaza el cuarto stream de un usuario y cerrar uno libera el cupo', () => {
    const { hub } = setup();
    const streams = [1, 2, 3].map(() => subscribe(hub, userA));
    expect(() => subscribe(hub, userA)).toThrow(DemoStreamLimitError);
    expect(() => subscribe(hub, userB)).not.toThrow();
    streams[0].unsubscribe();
    // Cerrar dos veces el mismo stream no libera un segundo cupo.
    streams[0].unsubscribe();
    expect(() => subscribe(hub, userA)).not.toThrow();
    expect(() => subscribe(hub, userA)).toThrow(DemoStreamLimitError);
  });

  it('rechaza el stream que pasa el tope de una IP, con usuarios distintos', () => {
    const { hub } = setup({ maxStreamsPerIp: 2 });
    const first = subscribe(hub, randomUUID(), '10.0.0.1');
    subscribe(hub, randomUUID(), '10.0.0.1');
    expect(() => subscribe(hub, randomUUID(), '10.0.0.1')).toThrow(
      DemoStreamLimitError,
    );
    expect(() => subscribe(hub, randomUUID(), '10.0.0.2')).not.toThrow();
    first.unsubscribe();
    // Cerrar dos veces el mismo stream no libera un segundo cupo.
    first.unsubscribe();
    expect(() => subscribe(hub, randomUUID(), '10.0.0.1')).not.toThrow();
    expect(() => subscribe(hub, randomUUID(), '10.0.0.1')).toThrow(
      DemoStreamLimitError,
    );
  });

  it('rechaza el stream que pasa el tope global', () => {
    const { hub } = setup({ maxStreams: 2 });
    const first = subscribe(hub, userA, '10.0.0.1');
    subscribe(hub, userB, '10.0.0.2');
    expect(() => subscribe(hub, randomUUID(), '10.0.0.3')).toThrow(
      DemoHubCapacityError,
    );
    first.unsubscribe();
    first.unsubscribe();
    expect(() => subscribe(hub, randomUUID(), '10.0.0.3')).not.toThrow();
    expect(() => subscribe(hub, randomUUID(), '10.0.0.4')).toThrow(
      DemoHubCapacityError,
    );
  });

  it('cerrar un stream libera a la vez los cupos de usuario, IP y global', () => {
    const { hub } = setup({ maxStreams: 3, maxStreamsPerIp: 3 });
    const streams = [1, 2, 3].map(() => subscribe(hub, userA));
    streams[0].unsubscribe();
    expect(() => subscribe(hub, userA)).not.toThrow();
  });

  it('un rechazo no consume ningún cupo', () => {
    const { hub } = setup({ maxStreams: 5, maxStreamsPerIp: 4 });
    for (let i = 0; i < 3; i++) subscribe(hub, userA);
    expect(() => subscribe(hub, userA)).toThrow(DemoStreamLimitError);
    subscribe(hub, userB);
    expect(() => subscribe(hub, userB)).toThrow(DemoStreamLimitError);
    expect(() => subscribe(hub, userB, '10.0.0.2')).not.toThrow();
    expect(() => subscribe(hub, userB, '10.0.0.3')).toThrow(
      DemoHubCapacityError,
    );
  });

  it('un send que lanza no afecta a los demás', () => {
    const { hub } = setup();
    hub.subscribe({ userId: userA, ip: '10.0.0.1' }, () => {
      throw new Error('roto');
    });
    const healthy = subscribe(hub, userA);
    expect(() => hub.accept(trace(userA))).not.toThrow();
    expect(() =>
      hub.notifyFault(userA, { mode: 'none', secondsLeft: 0 }),
    ).not.toThrow();
    expect(() => subscribe(hub, userA)).not.toThrow();
    expect(healthy.events.map((event) => event.type)).toEqual([
      'trace',
      'fault',
    ]);
  });

  it('después de close no entrega nada y rechaza suscripciones', () => {
    const { hub } = setup();
    const a = subscribe(hub, userA);
    hub.close();
    hub.accept(trace(userA));
    hub.notifyFault(userA, { mode: 'fail', secondsLeft: 120 });
    expect(a.events).toEqual([]);
    expect(() => subscribe(hub, userA)).toThrow(DemoHubClosedError);
    expect(() => a.unsubscribe()).not.toThrow();
  });
});
