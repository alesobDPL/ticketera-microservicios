import {
  GatewayRefundResponseSchema,
  MESSAGE_TYPES,
  PaymentsRefundSchema,
  type F3Message,
} from '@ticketera/contracts';
import { buildEnvelope, writeOutbox } from '@ticketera/messaging';
import type { Transaction } from 'kysely';
import type { Logger } from 'pino';
import { classifyAuxResponse } from '../charges/classify';
import type { ChargesRepository } from '../charges/charges.repository';
import type { PasarelaClient } from '../charges/pasarela.client';
import { CHARGE_MAX_ATTEMPTS, retryDelayMs } from '../charges/retry-policy';
import type { Database } from '../db/database';
import type { RefundsRepository } from './refunds.repository';

export type RefundResult =
  | { kind: 'done'; refundId: string; providerRefundId: string | null }
  | { kind: 'skipped'; reason: 'charge_not_found' | 'charge_rejected' };

type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class RefundHandler {
  constructor(
    private readonly charges: ChargesRepository,
    private readonly refunds: RefundsRepository,
    private readonly pasarela: PasarelaClient,
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly retryBaseMs: number,
    private readonly sleep: Sleep = defaultSleep,
  ) {}

  async begin(
    envelope: F3Message,
  ): Promise<{ done: RefundResult } | { retry: string }> {
    const command = PaymentsRefundSchema.parse(envelope);
    const correlationId = command.correlationId;
    const { reservationId } = command.payload;

    const charge = await this.charges.findByReservation(reservationId);
    if (!charge) {
      this.logger.warn(
        { correlationId, reservationId },
        'Reembolso solicitado sin cobro asociado',
      );
      return { done: { kind: 'skipped', reason: 'charge_not_found' } };
    }

    if (charge.status === 'PENDING') {
      return { retry: 'charge_pending' };
    }

    if (charge.status === 'REJECTED') {
      this.logger.warn(
        { correlationId, reservationId, chargeId: charge.id },
        'Reembolso solicitado sobre un cobro rechazado',
      );
      return { done: { kind: 'skipped', reason: 'charge_rejected' } };
    }

    const refund = await this.refunds.findOrCreate(charge.id, correlationId);
    if (refund.status === 'DONE') {
      return {
        done: {
          kind: 'done',
          refundId: refund.id,
          providerRefundId: refund.provider_refund_id,
        },
      };
    }

    for (let attempt = 1; attempt <= CHARGE_MAX_ATTEMPTS; attempt += 1) {
      const classification = classifyAuxResponse(
        await this.pasarela.refund(charge.id, correlationId),
        GatewayRefundResponseSchema,
      );

      if (classification.kind === 'ok') {
        return {
          done: {
            kind: 'done',
            refundId: refund.id,
            providerRefundId: classification.body.providerRefundId,
          },
        };
      }
      if (classification.kind === 'not_found') {
        this.logger.warn(
          { correlationId, chargeId: charge.id },
          'La pasarela no reconoce el cobro; se da el reembolso por hecho',
        );
        return {
          done: { kind: 'done', refundId: refund.id, providerRefundId: null },
        };
      }
      if (classification.kind === 'voided') {
        this.logger.warn(
          { correlationId, chargeId: charge.id },
          'El cobro ya estaba anulado; no hay nada que reembolsar',
        );
        return {
          done: { kind: 'done', refundId: refund.id, providerRefundId: null },
        };
      }

      await this.refunds.recordAttempt(refund.id, classification.lastError);
      if (attempt < CHARGE_MAX_ATTEMPTS) {
        await this.sleep(
          retryDelayMs((attempt - 1) as 0 | 1 | 2, this.retryBaseMs),
        );
      }
    }

    this.logger.warn(
      { correlationId, chargeId: charge.id },
      'No se pudo reembolsar el cobro',
    );
    return { retry: 'refund_failed' };
  }

  async finish(
    trx: Transaction<Database>,
    envelope: F3Message,
    result: RefundResult,
  ): Promise<void> {
    if (result.kind === 'skipped') return;

    const command = PaymentsRefundSchema.parse(envelope);
    await this.refunds.finish(trx, result.refundId, result.providerRefundId);
    await writeOutbox(
      trx,
      buildEnvelope({
        correlationId: command.correlationId,
        causationId: command.messageId,
        type: MESSAGE_TYPES.PAYMENT_REFUNDED,
        payload: {
          reservationId: command.payload.reservationId,
          refundId: result.refundId,
        },
      }),
    );
  }
}
