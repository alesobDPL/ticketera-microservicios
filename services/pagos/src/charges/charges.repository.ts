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

  async findByReservation(
    reservationId: string,
  ): Promise<Charge | undefined> {
    return this.db
      .selectFrom('charges')
      .selectAll()
      .where('reservation_id', '=', reservationId)
      .executeTakeFirst();
  }

  async recordAttempt(
    chargeId: string,
    lastError: string | null,
  ): Promise<void> {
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

  async requestVoid(chargeId: string): Promise<boolean> {
    const update = await this.db
      .updateTable('charges')
      .set({
        void_requested_at: sql<Date>`coalesce(void_requested_at, now())`,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', chargeId)
      .where('status', '=', 'PENDING')
      .executeTakeFirst();
    return update.numUpdatedRows > 0n;
  }

  async claimStale(staleAfterMs: number, limit: number): Promise<Charge[]> {
    return this.db.transaction().execute(async (trx) => {
      const cutoff = sql<Date>`now() - (${staleAfterMs}::bigint * interval '1 millisecond')`;
      const candidates = await trx
        .selectFrom('charges')
        .select('id')
        .where((eb) =>
          eb.or([
            eb('status', '=', 'PENDING'),
            eb.and([
              eb('status', '=', 'REJECTED'),
              eb('void_requested_at', 'is not', null),
              eb('voided_at', 'is', null),
            ]),
          ]),
        )
        .where('updated_at', '<', cutoff)
        .orderBy('updated_at')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();

      const claimed: Charge[] = [];
      for (const { id } of candidates) {
        const updated = await trx
          .updateTable('charges')
          .set({
            void_requested_at: sql<Date>`coalesce(void_requested_at, now())`,
            updated_at: sql<Date>`now()`,
          })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow();
        claimed.push(updated);
      }
      return claimed;
    });
  }

  async finish(
    trx: Transaction<Database>,
    result: ChargeResult,
  ): Promise<{ result: ChargeResult; closed: boolean }> {
    const charge = await trx
      .selectFrom('charges')
      .selectAll()
      .where('id', '=', result.chargeId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const existing = finalResult(charge);
    if (existing) {
      if (
        existing.status === 'rejected' &&
        charge.void_requested_at !== null &&
        charge.voided_at === null &&
        result.status === 'rejected' &&
        result.voided
      ) {
        await trx
          .updateTable('charges')
          .set({ voided_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
          .where('id', '=', charge.id)
          .execute();
      }
      return { result: existing, closed: false };
    }

    // La solicitud de anulación prevalece sobre una aprobación tardía.
    const outcome: ChargeResult =
      charge.void_requested_at !== null && result.status === 'approved'
        ? { chargeId: result.chargeId, status: 'rejected', reason: 'timeout' }
        : result;

    await trx
      .updateTable('charges')
      .set({
        status: outcome.status === 'approved' ? 'APPROVED' : 'REJECTED',
        provider_charge_id:
          outcome.status === 'approved' ? outcome.providerChargeId : null,
        rejection_reason:
          outcome.status === 'rejected' ? outcome.reason : null,
        voided_at:
          outcome.status === 'rejected' && outcome.voided
            ? sql<Date>`now()`
            : null,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', result.chargeId)
      .execute();
    return { result: outcome, closed: true };
  }
}
