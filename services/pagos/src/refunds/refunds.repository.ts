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

  async finish(
    trx: Transaction<Database>,
    refundId: string,
    providerRefundId: string | null,
  ): Promise<void> {
    const refund = await trx
      .selectFrom('refunds')
      .selectAll()
      .where('id', '=', refundId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (refund.status === 'DONE') return;

    await trx
      .updateTable('refunds')
      .set({
        status: 'DONE',
        provider_refund_id: providerRefundId,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', refundId)
      .execute();
  }
}
