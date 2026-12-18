import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { F3Message } from '@ticketera/contracts';
import { sql, type Selectable, type Transaction } from 'kysely';
import { PagosDatabase, type Database } from '../db/database';
import type { DefinitiveResult } from './classify';

export type Charge = Selectable<Database['charges']>;

export type ChargeResult = DefinitiveResult & { chargeId: string };

export function finalResult(charge: Charge): ChargeResult | undefined {
  if (charge.status === 'PENDING') return undefined;
  if (charge.status === 'APPROVED' && charge.provider_charge_id !== null) {
    return {
      chargeId: charge.id,
      status: 'approved',
      providerChargeId: charge.provider_charge_id,
    };
  }
  if (charge.status === 'REJECTED' && charge.rejection_reason !== null) {
    return {
      chargeId: charge.id,
      status: 'rejected',
      reason: charge.rejection_reason,
    };
  }
  throw new Error('El cobro final carece de su resultado');
}

@Injectable()
export class ChargesRepository {
  constructor(private readonly db: PagosDatabase) {}

  async findOrCreate(command: F3Message<'payments.charge'>): Promise<Charge> {
    const { reservationId, userId, amount } = command.payload;
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('charges')
        .values({
          id: randomUUID(),
          reservation_id: reservationId,
          user_id: userId,
          amount_clp: amount,
          status: 'PENDING',
          correlation_id: command.correlationId,
        })
        .onConflict((conflict) => conflict.column('reservation_id').doNothing())
        .execute();
      return trx
        .selectFrom('charges')
        .selectAll()
        .where('reservation_id', '=', reservationId)
        .executeTakeFirstOrThrow();
    });
  }

  async recordUncertainty(chargeId: string, lastError: string): Promise<void> {
    await this.db
      .updateTable('charges')
      .set((eb) => ({
        attempts: eb('attempts', '+', 1),
        last_error: lastError,
        updated_at: sql<Date>`now()`,
      }))
      .where('id', '=', chargeId)
      .where('status', '=', 'PENDING')
      .execute();
  }

  async finish(
    trx: Transaction<Database>,
    result: ChargeResult,
  ): Promise<ChargeResult> {
    const charge = await trx
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', result.chargeId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const existing = finalResult(charge);
    if (existing) return existing;

    await trx
      .updateTable('charges')
      .set({
        status: result.status === 'approved' ? 'APPROVED' : 'REJECTED',
        provider_charge_id:
          result.status === 'approved' ? result.providerChargeId : null,
        rejection_reason: result.status === 'rejected' ? result.reason : null,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', result.chargeId)
      .execute();
    return result;
  }
}
