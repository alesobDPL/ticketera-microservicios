import type { Logger } from 'pino';

type CircuitState = 'closed' | 'open' | 'half_open';

interface CircuitBreakerOptions {
  failureThreshold?: number;
  windowMs?: number;
  openMs?: number;
  now?: () => number;
  logger: Pick<Logger, 'info' | 'warn'>;
}

export class CircuitBreaker {
  private currentState: CircuitState = 'closed';
  private failures: number[] = [];
  private openedAt = 0;
  private probeStartedAt = 0;

  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly openMs: number;
  private readonly now: () => number;
  private readonly logger: CircuitBreakerOptions['logger'];

  constructor({
    failureThreshold = 4,
    windowMs = 60_000,
    openMs = 15_000,
    now = Date.now,
    logger,
  }: CircuitBreakerOptions) {
    this.failureThreshold = failureThreshold;
    this.windowMs = windowMs;
    this.openMs = openMs;
    this.now = now;
    this.logger = logger;
  }

  tryAcquire(): boolean {
    if (this.currentState === 'closed') return true;
    const time = this.now();
    if (this.currentState === 'half_open') {
      if (time - this.probeStartedAt >= this.openMs) this.open(time);
      return false;
    }
    if (time - this.openedAt >= this.openMs) {
      // La transición concede la única prueba del estado semiabierto.
      this.currentState = 'half_open';
      this.probeStartedAt = time;
      this.logger.info('Circuito semiabierto');
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    if (this.currentState === 'open') return;
    this.failures = [];
    if (this.currentState === 'half_open') {
      this.currentState = 'closed';
      this.logger.info('Circuito cerrado');
    }
  }

  recordFailure(): void {
    if (this.currentState === 'open') return;
    const time = this.now();
    if (this.currentState === 'half_open') {
      this.open(time);
      return;
    }
    this.failures = this.failures.filter(
      (failureAt) => time - failureAt <= this.windowMs,
    );
    this.failures.push(time);
    if (this.failures.length >= this.failureThreshold) this.open(time);
  }

  state(): CircuitState {
    return this.currentState;
  }

  private open(time: number): void {
    this.currentState = 'open';
    this.openedAt = time;
    this.logger.warn('Circuito abierto');
  }
}
