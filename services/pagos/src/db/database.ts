import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { PaymentRejectionReason } from '@ticketera/contracts';
import type { MessagingDatabase } from '@ticketera/messaging';
import { Kysely, PostgresDialect, type Generated } from 'kysely';
import { Pool } from 'pg';

export interface Database extends MessagingDatabase {
  charges: {
    id: string;
    reservation_id: string;
    user_id: string;
    amount_clp: number;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    provider_charge_id: string | null;
    rejection_reason: PaymentRejectionReason | null;
    attempts: Generated<number>;
    last_error: string | null;
    correlation_id: string;
    void_requested_at: Date | null;
    voided_at: Date | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  refunds: {
    id: string;
    charge_id: string;
    status: 'REQUESTED' | 'DONE';
    provider_refund_id: string | null;
    attempts: Generated<number>;
    last_error: string | null;
    correlation_id: string;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
}

export class PagosDatabase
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
    const logger = new Logger(PagosDatabase.name);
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
