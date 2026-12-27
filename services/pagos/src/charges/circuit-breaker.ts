import type { Logger } from 'pino';

type CircuitState = 'closed' | 'open' | 'half_open';

interface CircuitBreakerOptions {
  failureThreshold?: number;
  windowMs?: number;
  openMs?: number;
  /** Cierra solo, contado desde que se abrió. Sin él, espera una prueba. */
  resetMs?: number;
  now?: () => number;
  onStateChange?: (state: CircuitState) => void;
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
  private readonly resetMs: number | undefined;
  private readonly now: () => number;
  private readonly logger: CircuitBreakerOptions['logger'];
  private readonly onStateChange: CircuitBreakerOptions['onStateChange'];

  constructor({
    failureThreshold = 4,
    windowMs = 60_000,
    openMs = 15_000,
    resetMs,
    now = Date.now,
    onStateChange,
    logger,
  }: CircuitBreakerOptions) {
    this.failureThreshold = failureThreshold;
    this.windowMs = windowMs;
    this.openMs = openMs;
    this.resetMs = resetMs;
    this.now = now;
    this.logger = logger;
    this.onStateChange = onStateChange;
  }

  tryAcquire(): boolean {
    if (this.currentState === 'closed') return true;
    const time = this.now();
    if (this.resetDue(time)) {
      this.failures = [];
      this.close();
      return true;
    }
    if (this.currentState === 'half_open') {
      if (time - this.probeStartedAt >= this.openMs) this.open(time);
      return false;
    }
    if (time - this.openedAt >= this.openMs) {
      // La transición concede la única prueba del estado semiabierto.
      this.currentState = 'half_open';
      this.probeStartedAt = time;
      this.logger.info('Circuito semiabierto');
      this.notify();
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    if (this.currentState === 'open') return;
    this.failures = [];
    if (this.currentState === 'half_open') this.close();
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

  /** Estado visible: pasa a semiabierto o cerrado a su hora, sin gastar la prueba. */
  observedState(): CircuitState {
    if (this.currentState === 'closed') return 'closed';
    const time = this.now();
    if (this.resetDue(time)) return 'closed';
    if (this.currentState === 'open' && time - this.openedAt >= this.openMs) {
      return 'half_open';
    }
    return this.currentState;
  }

  /** Una prueba en curso frena el cierre solo; una sin resultado, no. */
  private resetDue(time: number): boolean {
    if (this.resetMs === undefined || time - this.openedAt < this.resetMs) {
      return false;
    }
    return (
      this.currentState !== 'half_open' ||
      time - this.probeStartedAt >= this.openMs
    );
  }

  private close(): void {
    this.currentState = 'closed';
    this.logger.info('Circuito cerrado');
    this.notify();
  }

  private open(time: number): void {
    this.currentState = 'open';
    this.openedAt = time;
    this.logger.warn('Circuito abierto');
    this.notify();
  }

  private notify(): void {
    try {
      this.onStateChange?.(this.currentState);
    } catch (err) {
      this.logger.warn({ err }, 'Falló el aviso de cambio del circuito');
    }
  }
}
