import {
  GatewayVoidResponseSchema,
  type F3Message,
  type PaymentRejectionReason,
} from '@ticketera/contracts';
import type { DemoTelemetry } from '@ticketera/messaging';
import type { Logger } from 'pino';
import { laneOf, type CircuitLanes } from './circuit-lanes';
import { finalResult, type Charge, type ChargesRepository } from './charges.repository';
import { classifyAuxResponse, type DefinitiveResult } from './classify';
import type { PasarelaClient } from './pasarela.client';
import { CHARGE_MAX_ATTEMPTS, retryDelayMs } from './retry-policy';

export type ExecuteResult =
  | { kind: 'final'; result: DefinitiveResult; attempt?: number }
  | { kind: 'retry'; lastError: string };

type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class ChargeExecutor {
  constructor(
    private readonly charges: ChargesRepository,
    private readonly pasarela: PasarelaClient,
    private readonly breakers: CircuitLanes,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly retryBaseMs: number,
    private readonly sleep: Sleep = defaultSleep,
    private readonly telemetry?: Pick<DemoTelemetry, 'trace'>,
  ) {}

  async execute(
    charge: Charge,
    command: F3Message<'payments.charge'>,
  ): Promise<ExecuteResult> {
    const correlationId = command.correlationId;
    if (charge.void_requested_at !== null) {
      // Ya se pidió anular en un intento anterior: nunca se vuelve a cobrar.
      return this.voidAndReject(charge, 'timeout', correlationId);
    }

    const breaker = this.breakers[laneOf(command.payload.demoFault)];
    let uncertain = false;
    for (let attempt = 1; attempt <= CHARGE_MAX_ATTEMPTS; attempt += 1) {
      if (!breaker.tryAcquire()) {
        return uncertain
          ? this.voidAndReject(charge, 'circuit_open', correlationId)
          : { kind: 'final', result: rejected('circuit_open') };
      }

      const classification = await this.pasarela.charge(
        charge.id,
        command.payload.amount,
        command.payload.demoFault,
        correlationId,
      );
      if (classification.kind === 'approved' || classification.kind === 'declined') {
        breaker.recordSuccess();
      } else {
        breaker.recordFailure();
      }
      await this.charges.recordAttempt(
        charge.id,
        classification.kind === 'approved' ? null : classification.lastError,
      );
      this.logger.info(
        { correlationId, chargeId: charge.id, attempt, result: classification.kind },
        'Intento de cobro',
      );

      if (classification.kind === 'approved') {
        return {
          kind: 'final',
          result: {
            status: 'approved',
            providerChargeId: classification.providerChargeId,
          },
          attempt,
        };
      }
      if (classification.kind === 'declined') {
        return { kind: 'final', result: rejected('gateway_error') };
      }

      if (classification.kind === 'uncertain') uncertain = true;

      const delay =
        attempt < CHARGE_MAX_ATTEMPTS
          ? retryDelayMs((attempt - 1) as 0 | 1 | 2, this.retryBaseMs)
          : undefined;
      // La traza sale antes de esperar: la espera se ve mientras ocurre.
      this.traceRetry(charge, attempt, classification.lastError, delay);

      if (delay !== undefined) {
        this.logger.info(
          { correlationId, chargeId: charge.id, delay },
          `Reintento en ${delay} ms`,
        );
        await this.sleep(delay);
      }
    }

    return uncertain
      ? this.voidAndReject(charge, 'timeout', correlationId)
      : { kind: 'final', result: rejected('gateway_error') };
  }

  private traceRetry(
    charge: Charge,
    attempt: number,
    lastError: string,
    delay: number | undefined,
  ): void {
    const cause = lastError === 'timeout' ? 'timeout' : 'error de la pasarela';
    const wait =
      delay === undefined
        ? ''
        : `. Reintento en ${(delay / 1000).toFixed(1).replace('.', ',')} s`;
    this.telemetry?.trace({
      step: 'pagos',
      status: 'retry',
      detail: `Intento ${attempt} de ${CHARGE_MAX_ATTEMPTS}: ${cause}${wait}`,
      userId: charge.user_id,
      reservationId: charge.reservation_id,
      correlationId: charge.correlation_id,
    });
  }

  async voidAndReject(
    charge: Charge,
    reason: 'timeout' | 'circuit_open',
    correlationId: string,
  ): Promise<ExecuteResult> {
    if (!(await this.charges.requestVoid(charge.id))) {
      const current = await this.charges.findByReservation(charge.reservation_id);
      const result = current && finalResult(current);
      return result
        ? { kind: 'final', result }
        : { kind: 'retry', lastError: 'void_charge_not_final' };
    }

    return this.voidAtGateway(charge, reason, correlationId);
  }

  async voidAtGateway(
    charge: Charge,
    reason: 'timeout' | 'circuit_open',
    correlationId: string,
  ): Promise<ExecuteResult> {
    for (let attempt = 1; attempt <= CHARGE_MAX_ATTEMPTS; attempt += 1) {
      const classification = classifyAuxResponse(
        await this.pasarela.void(charge.id, correlationId),
        GatewayVoidResponseSchema,
      );
      // La pasarela confirma también las anulaciones repetidas con HTTP 200.
      if (classification.kind === 'ok') {
        this.logger.info({ correlationId, chargeId: charge.id }, 'Cobro anulado');
        return {
          kind: 'final',
          result: { status: 'rejected', reason, voided: true },
        };
      }
      if (attempt < CHARGE_MAX_ATTEMPTS) {
        await this.sleep(retryDelayMs((attempt - 1) as 0 | 1 | 2, this.retryBaseMs));
      }
    }

    this.logger.warn(
      { correlationId, chargeId: charge.id },
      'No se pudo anular el cobro',
    );
    return { kind: 'retry', lastError: 'void_failed' };
  }
}

function rejected(reason: PaymentRejectionReason): DefinitiveResult {
  return { status: 'rejected', reason };
}
