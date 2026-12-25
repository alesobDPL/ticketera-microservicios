import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql, type Selectable, type Transaction } from 'kysely';
import { PagosDatabase, type Database } from '../db/database';

export type Refund = Selectable<Database['refunds']>;

@Injectable()
export class RefundsRepository {
  constructor(private readonly db: PagosDatabase) {}

  async findOrCreate(
    chargeId: string,
    correlationId: string,
  ): Promise<Refund> {
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('refunds')
        .values({
          id: randomUUID(),
          charge_id: chargeId,
          status: 'REQUESTED',
          correlation_id: correlationId,
        })
        .onConflict((conflict) => conflict.column('charge_id').doNothing())
        .execute();
      return trx
        .selectFrom('refunds')
        .selectAll()
        .where('charge_id', '=', chargeId)
        .executeTakeFirstOrThrow();
    });
  }

  async recordAttempt(refundId: string, lastError: string): Promise<void> {
    await this.db
      .updateTable('refunds')
      .set((eb) => ({
        attempts: eb('attempts', '+', 1),
        last_error: lastError,
        updated_at: sql<Date>`now()`,
      }))
      .where('id', '=', refundId)
      .where('status', '=', 'REQUESTED')
      .execute();
  }

  async findStale(
    staleAfterMs: number,
    limit: number,
  ): Promise<Array<Refund & { reservationId: string }>> {
    return this.db.transaction().execute(async (trx) => {
      const cutoff = sql<Date>`now() - (${staleAfterMs}::bigint * interval '1 millisecond')`;
      const candidates = await trx
        .selectFrom('refunds')
        .innerJoin('charges', 'charges.id', 'refunds.charge_id')
        .select(['refunds.id as id', 'charges.reservation_id as reservationId'])
        .where('refunds.status', '=', 'REQUESTED')
        .where('refunds.updated_at', '<', cutoff)
        .orderBy('refunds.updated_at')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();

      const claimed: Array<Refund & { reservationId: string }> = [];
      for (const candidate of candidates) {
        const updated = await trx
          .updateTable('refunds')
          .set({ updated_at: sql<Date>`now()` })
          .where('id', '=', candidate.id)
          .where('status', '=', 'REQUESTED')
          .where('updated_at', '<', cutoff)
          .returningAll()
          .executeTakeFirst();
        if (updated) {
          claimed.push({ ...updated, reservationId: candidate.reservationId });
        }
      }
      return claimed;
    });
  }

  async finish(
    trx: Transaction<Database>,
    refundId: string,
    providerRefundId: string | null,
  ): Promise<boolean> {
    const refund = await trx
      .selectFrom('refunds')
      .selectAll()
      .where('id', '=', refundId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (refund.status === 'DONE') return false;

    await trx
      .updateTable('refunds')
      .set({
        status: 'DONE',
        provider_refund_id: providerRefundId,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', refundId)
      .execute();
    return true;
  }
}
