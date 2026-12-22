import {
  MESSAGE_TYPES,
  PaymentsChargeSchema,
  type F3Message,
} from '@ticketera/contracts';
import { buildEnvelope, writeOutbox } from '@ticketera/messaging';
import type { Transaction } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../db/database';
import {
  ChargesRepository,
  finalResult,
  type ChargeResult,
} from './charges.repository';
import { PasarelaClient } from './pasarela.client';

export class ChargeHandler {
  constructor(
    private readonly charges: ChargesRepository,
    private readonly pasarela: PasarelaClient,
    private readonly logger: Pick<Logger, 'info'>,
  ) {}

  private context(command: F3Message<'payments.charge'>, chargeId: string) {
    return {
      correlationId: command.correlationId,
      messageId: command.messageId,
      reservationId: command.payload.reservationId,
      chargeId,
      type: command.type,
    };
  }

  async begin(
    envelope: F3Message,
  ): Promise<{ done: ChargeResult } | { retry: string }> {
    const command = PaymentsChargeSchema.parse(envelope);
    const charge = await this.charges.findOrCreate(command);
    const existing = finalResult(charge);
    if (existing) return { done: existing };

    const context = this.context(command, charge.id);
    this.logger.info(context, 'Cobro iniciado');
    // findOrCreate ya terminó su transacción antes de efectuar el pedido HTTP.
    const result = await this.pasarela.charge(
      charge.id,
      command.payload.amount,
      command.payload.demoFault,
      command.correlationId,
    );
    this.logger.info(context, `Respuesta de la pasarela: ${result.kind}`);
    if (result.kind === 'uncertain') {
      await this.charges.recordUncertainty(charge.id, result.lastError);
      return { retry: result.lastError };
    }
    if (result.kind === 'approved') {
      return {
        done: {
          chargeId: charge.id,
          status: 'approved',
          providerChargeId: result.providerChargeId,
        },
      };
    }
    return {
      done: {
        chargeId: charge.id,
        status: 'rejected',
        reason: 'gateway_error',
      },
    };
  }

  async finish(
    trx: Transaction<Database>,
    envelope: F3Message,
    result: ChargeResult,
  ): Promise<void> {
    const command = PaymentsChargeSchema.parse(envelope);
    const definitive = await this.charges.finish(trx, result);
    const context = {
      correlationId: command.correlationId,
      causationId: command.messageId,
    };
    const payload = {
      reservationId: command.payload.reservationId,
      chargeId: definitive.chargeId,
    };
    if (definitive.status === 'approved') {
      await writeOutbox(
        trx,
        buildEnvelope({
          ...context,
          type: MESSAGE_TYPES.PAYMENT_APPROVED,
          payload: {
            ...payload,
            providerChargeId: definitive.providerChargeId,
          },
        }),
      );
    } else {
      await writeOutbox(
        trx,
        buildEnvelope({
          ...context,
          type: MESSAGE_TYPES.PAYMENT_REJECTED,
          payload: { ...payload, reason: definitive.reason },
        }),
      );
    }
    this.logger.info(
      this.context(command, definitive.chargeId),
      `Resultado del cobro: ${definitive.status}`,
    );
  }
}
