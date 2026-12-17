import { createMessagingTables, dropMessagingTables } from '@ticketera/messaging';
import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('reservations')
    .addColumn('idempotency_key', 'text')
    .addColumn('confirmed_at', 'timestamptz')
    .addColumn('status_reason', 'text')
    .addColumn('payment_rejection_reason', 'text')
    .addColumn('refund_status', 'text')
    .execute();

  await db.schema
    .alterTable('reservations')
    .addCheckConstraint(
      'reservations_status_reason_check',
      sql`status_reason in ('released', 'hold_expired', 'payment_expired', 'payment_rejected', 'confirmed')`,
    )
    .execute();
  await db.schema
    .alterTable('reservations')
    .addCheckConstraint(
      'reservations_payment_rejection_reason_check',
      sql`payment_rejection_reason in ('gateway_error', 'timeout', 'circuit_open')`,
    )
    .execute();
  await db.schema
    .alterTable('reservations')
    .addCheckConstraint(
      'reservations_refund_status_check',
      sql`refund_status in ('requested', 'done')`,
    )
    .execute();

  await db.schema
    .alterTable('event_seats')
    .dropConstraint('event_seats_reservation_check')
    .execute();
  await db.schema
    .alterTable('event_seats')
    .addCheckConstraint(
      'event_seats_reservation_check',
      sql`(status = 'available' and reservation_id is null)
          or (status = 'held' and reservation_id is not null)
          or status = 'sold'`,
    )
    .execute();

  await createMessagingTables(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('event_seats')
    .dropConstraint('event_seats_reservation_check')
    .execute();
  // PostgreSQL valida las filas existentes y revierte la migración si hay ventas vinculadas.
  await db.schema
    .alterTable('event_seats')
    .addCheckConstraint(
      'event_seats_reservation_check',
      sql`(status = 'held') = (reservation_id is not null)`,
    )
    .execute();

  await db.schema
    .alterTable('reservations')
    .dropColumn('idempotency_key')
    .dropColumn('confirmed_at')
    .dropColumn('status_reason')
    .dropColumn('payment_rejection_reason')
    .dropColumn('refund_status')
    .execute();
  await dropMessagingTables(db);
}
