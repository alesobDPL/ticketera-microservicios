import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import type {
  PaymentRejectionReason,
  ReservationStatus,
  ReservationStatusReason,
  SeatStatus,
  UserType,
} from '@ticketera/contracts';
import type { MessagingDatabase } from '@ticketera/messaging';
import { Kysely, PostgresDialect, type Generated } from 'kysely';
import { Pool } from 'pg';

export interface Database extends MessagingDatabase {
  event_seats: {
    event_id: string;
    seat_id: string;
    label: string;
    status: SeatStatus;
    reservation_id: string | null;
  };
  reservations: {
    id: string;
    user_id: string;
    buyer_type: UserType;
    buyer_name: string;
    buyer_email: string;
    event_id: string;
    event_name: string;
    event_starts_at: Date;
    price_clp: number;
    status: ReservationStatus;
    expires_at: Date;
    total_clp: number;
    correlation_id: string;
    created_at: Generated<Date>;
    idempotency_key: string | null;
    confirmed_at: Date | null;
    status_reason: ReservationStatusReason | null;
    payment_rejection_reason: PaymentRejectionReason | null;
    refund_status: 'requested' | 'done' | null;
    // Huella de la IP que retuvo; nula con el tope por IP apagado.
    client_key: string | null;
  };
  reservation_seats: {
    reservation_id: string;
    event_id: string;
    seat_id: string;
    label: string;
  };
}

export class ReservasDatabase
  extends Kysely<Database>
  implements OnApplicationShutdown
{
  constructor(connectionString: string) {
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 2000,
      options:
        '-c statement_timeout=2000 -c lock_timeout=1000 -c idle_in_transaction_session_timeout=5000',
      query_timeout: 2500,
      async onConnect(client) {
        await client.query(
          "set default_transaction_isolation = 'read committed'",
        );
      },
    });
    super({ dialect: new PostgresDialect({ pool }) });
    const logger = new Logger(ReservasDatabase.name);
    pool.on('error', (error) => {
      logger.warn({
        err: error,
        msg: 'Se perdió una conexión ociosa a PostgreSQL',
      });
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.destroy();
  }
}
