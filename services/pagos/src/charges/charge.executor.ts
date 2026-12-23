import {
  GatewayVoidResponseSchema,
  type F3Message,
  type PaymentRejectionReason,
} from '@ticketera/contracts';
import type { Logger } from 'pino';
import { CircuitBreaker } from './circuit-breaker';
import type { Charge, ChargesRepository } from './charges.repository';
import { classifyAuxResponse, type DefinitiveResult } from './classify';
import type { PasarelaClient } from './pasarela.client';
import { CHARGE_MAX_ATTEMPTS, retryDelayMs } from './retry-policy';

export type ExecuteResult =
  | { kind: 'final'; result: DefinitiveResult }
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
    private readonly breaker: CircuitBreaker,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly retryBaseMs: number,
    private readonly sleep: Sleep = defaultSleep,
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

    let uncertain = false;
    for (let attempt = 1; attempt <= CHARGE_MAX_ATTEMPTS; attempt += 1) {
      if (!this.breaker.tryAcquire()) {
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
      await this.charges.recordAttempt(
        charge.id,
        classification.kind === 'approved' ? null : classification.lastError,
      );
      this.logger.info(
        { correlationId, chargeId: charge.id, attempt, result: classification.kind },
        'Intento de cobro',
      );

      if (classification.kind === 'approved') {
        this.breaker.recordSuccess();
        return {
          kind: 'final',
          result: {
            status: 'approved',
            providerChargeId: classification.providerChargeId,
          },
        };
      }
      if (classification.kind === 'declined') {
        this.breaker.recordSuccess();
        return { kind: 'final', result: rejected('gateway_error') };
      }

      this.breaker.recordFailure();
      if (classification.kind === 'uncertain') uncertain = true;

      if (attempt < CHARGE_MAX_ATTEMPTS) {
        const delay = retryDelayMs((attempt - 1) as 0 | 1 | 2, this.retryBaseMs);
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

  async voidAndReject(
    charge: Charge,
    reason: 'timeout' | 'circuit_open',
    correlationId: string,
  ): Promise<ExecuteResult> {
    await this.charges.requestVoid(charge.id);

    for (let attempt = 1; attempt <= CHARGE_MAX_ATTEMPTS; attempt += 1) {
      const classification = classifyAuxResponse(
        await this.pasarela.void(charge.id, correlationId),
        GatewayVoidResponseSchema,
      );
      if (classification.kind === 'ok' || classification.kind === 'voided') {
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
