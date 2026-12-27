import { randomUUID } from 'node:crypto';
import {
  ServiceNameSchema,
  type DemoFaultState,
  type DemoServiceStatus,
  type DemoState,
  type DemoStreamEvent,
  type DemoTrace,
  type Heartbeat,
  type ServiceName,
  type Trace,
} from '@ticketera/contracts';

const DEFAULT_STALE_AFTER_MS = 15_000;
const DEAD_INSTANCE_TTL_MS = 60_000;
const TRACE_TTL_MS = 10 * 60_000;
const MAX_TRACES_PER_USER = 100;
const MAX_STREAMS_PER_USER = 3;

export class DemoStreamLimitError extends Error {
  constructor() {
    super('El usuario o su IP ya tienen el máximo de streams abiertos');
    this.name = 'DemoStreamLimitError';
  }
}

export class DemoHubCapacityError extends Error {
  constructor() {
    super('El hub demo ya tiene el máximo de streams abiertos');
    this.name = 'DemoHubCapacityError';
  }
}

export class DemoHubClosedError extends Error {
  constructor() {
    super('El hub demo está cerrado');
    this.name = 'DemoHubClosedError';
  }
}

interface Instance {
  heartbeat: Heartbeat;
  receivedAt: number;
  // Falso hasta que llega un latido posterior a la última reconexión.
  heard: boolean;
}

interface StoredTrace {
  trace: DemoTrace;
  receivedAt: number;
}

export interface DemoSubscription {
  userId: string;
  ip: string;
}

interface Subscriber {
  send(event: DemoStreamEvent): void;
}

function emptyRow(
  service: ServiceName,
  health: DemoServiceStatus['health'],
): DemoServiceStatus {
  return {
    service,
    instanceId: null,
    health,
    breaker: null,
    queueDepth: null,
  };
}

export class DemoHub {
  private readonly now: () => number;
  private readonly staleAfterMs: number;
  private readonly instances = new Map<ServiceName, Map<string, Instance>>();
  private readonly traces = new Map<string, StoredTrace[]>();
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly streamsByIp = new Map<string, number>();
  private readonly maxStreams: number;
  private readonly maxStreamsPerIp: number;
  private streamCount = 0;
  private connectedAt: number | null = null;
  private self: DemoServiceStatus['health'] = 'unknown';
  private closed = false;

  constructor({
    now = Date.now,
    staleAfterMs = DEFAULT_STALE_AFTER_MS,
    maxStreams,
    maxStreamsPerIp,
  }: {
    now?: () => number;
    staleAfterMs?: number;
    maxStreams: number;
    maxStreamsPerIp: number;
  }) {
    this.now = now;
    this.staleAfterMs = staleAfterMs;
    this.maxStreams = maxStreams;
    this.maxStreamsPerIp = maxStreamsPerIp;
  }

  accept(message: Trace | Heartbeat): void {
    if (this.closed) return;
    this.forgetOldTraces();
    if (message.kind === 'trace') this.acceptTrace(message);
    else this.acceptHeartbeat(message);
  }

  setBroker(connected: boolean): void {
    if (!connected) {
      this.connectedAt = null;
      return;
    }
    if (this.connectedAt !== null) return;
    this.connectedAt = this.now();
    for (const instances of this.instances.values()) {
      for (const instance of instances.values()) instance.heard = false;
    }
  }

  setSelf(health: Heartbeat['health']): void {
    this.self = health;
  }

  state(): DemoState {
    this.forgetOldTraces();
    let queueDepth: number | null = null;
    const services = ServiceNameSchema.options.flatMap((service) => {
      if (service === 'gateway') return [emptyRow(service, this.self)];
      const instances = this.liveInstances(service);
      if (instances.length === 0) return [emptyRow(service, 'unknown')];

      const rows = instances.map((instance) => this.row(service, instance));
      // La cola es del servicio: cuenta una vez, con la lectura más reciente.
      let latest: { depth: number; receivedAt: number } | undefined;
      rows.forEach((row, index) => {
        const { receivedAt } = instances[index];
        if (row.queueDepth === null) return;
        if (!latest || receivedAt >= latest.receivedAt)
          latest = { depth: row.queueDepth, receivedAt };
      });
      if (latest) queueDepth = (queueDepth ?? 0) + latest.depth;
      return rows;
    });
    return {
      services,
      rabbitmq: {
        health: this.connectedAt === null ? 'down' : 'up',
        queueDepth,
      },
    };
  }

  subscribe(
    { userId, ip }: DemoSubscription,
    send: (event: DemoStreamEvent) => void,
  ): () => void {
    if (this.closed) throw new DemoHubClosedError();
    const subscribers = this.subscribers.get(userId) ?? new Set<Subscriber>();
    const fromIp = this.streamsByIp.get(ip) ?? 0;
    if (
      subscribers.size >= MAX_STREAMS_PER_USER ||
      fromIp >= this.maxStreamsPerIp
    )
      throw new DemoStreamLimitError();
    if (this.streamCount >= this.maxStreams) throw new DemoHubCapacityError();
    const subscriber = { send };
    subscribers.add(subscriber);
    this.subscribers.set(userId, subscribers);
    this.streamsByIp.set(ip, fromIp + 1);
    this.streamCount += 1;

    this.forgetOldTraces();
    for (const { trace } of this.traces.get(userId) ?? [])
      this.deliver(subscriber, { type: 'trace', trace });

    return () => {
      const current = this.subscribers.get(userId);
      if (!current?.delete(subscriber)) return;
      if (current.size === 0) this.subscribers.delete(userId);
      this.streamCount -= 1;
      const rest = this.streamsByIp.get(ip)! - 1;
      if (rest === 0) this.streamsByIp.delete(ip);
      else this.streamsByIp.set(ip, rest);
    };
  }

  notifyFault(userId: string, fault: DemoFaultState): void {
    this.publish(userId, { type: 'fault', fault });
  }

  close(): void {
    this.closed = true;
    this.subscribers.clear();
    this.streamsByIp.clear();
    this.streamCount = 0;
    this.traces.clear();
  }

  private acceptTrace(message: Trace): void {
    const trace: DemoTrace = { ...message, id: randomUUID() };
    const stored = this.traces.get(message.userId) ?? [];
    stored.push({ trace, receivedAt: this.now() });
    if (stored.length > MAX_TRACES_PER_USER) stored.shift();
    this.traces.set(message.userId, stored);
    this.publish(message.userId, { type: 'trace', trace });
  }

  private acceptHeartbeat(heartbeat: Heartbeat): void {
    // La fila de gateway sale solo de `setSelf`.
    if (heartbeat.service === 'gateway') return;
    const instances =
      this.instances.get(heartbeat.service) ?? new Map<string, Instance>();
    instances.set(heartbeat.instanceId, {
      heartbeat,
      receivedAt: this.now(),
      heard: true,
    });
    this.instances.set(heartbeat.service, instances);
    this.liveInstances(heartbeat.service);
  }

  // Quita las instancias muertas, salvo la del latido más reciente.
  private liveInstances(service: ServiceName): Instance[] {
    const instances = this.instances.get(service);
    if (!instances) return [];
    const connectedAt = this.connectedAt;
    if (connectedAt !== null && instances.size > 1) {
      const newest = [...instances.values()].reduce((a, b) =>
        b.receivedAt > a.receivedAt ? b : a,
      );
      for (const [instanceId, instance] of instances) {
        const since = instance.heard ? instance.receivedAt : connectedAt;
        if (instance !== newest && this.now() - since >= DEAD_INSTANCE_TTL_MS)
          instances.delete(instanceId);
      }
    }
    return [...instances.values()].sort((a, b) =>
      a.heartbeat.instanceId.localeCompare(b.heartbeat.instanceId),
    );
  }

  private row(service: ServiceName, instance: Instance): DemoServiceStatus {
    const { heartbeat } = instance;
    const health = this.health(instance);
    const alive = health === 'up' || health === 'degraded';
    return {
      service,
      instanceId: heartbeat.instanceId,
      health,
      breaker: alive ? heartbeat.breaker : null,
      queueDepth: alive ? heartbeat.queueDepth : null,
    };
  }

  private health(instance: Instance): DemoServiceStatus['health'] {
    // Sin broker no llegan latidos: no se sabe si el servicio está caído.
    if (this.connectedAt === null) return 'unknown';
    const since = instance.heard ? instance.receivedAt : this.connectedAt;
    if (this.now() - since >= this.staleAfterMs) return 'down';
    return instance.heard ? instance.heartbeat.health : 'unknown';
  }

  // También olvida a los usuarios que no vuelven: el mapa no crece sin límite.
  private forgetOldTraces(): void {
    const oldest = this.now() - TRACE_TTL_MS;
    for (const [userId, stored] of this.traces) {
      const firstValid = stored.findIndex((entry) => entry.receivedAt > oldest);
      if (firstValid === -1) this.traces.delete(userId);
      else if (firstValid > 0) stored.splice(0, firstValid);
    }
  }

  private publish(userId: string, event: DemoStreamEvent): void {
    for (const subscriber of this.subscribers.get(userId) ?? [])
      this.deliver(subscriber, event);
  }

  private deliver(subscriber: Subscriber, event: DemoStreamEvent): void {
    try {
      subscriber.send(event);
    } catch {
      // Un stream roto no puede afectar a los demás.
    }
  }
}
