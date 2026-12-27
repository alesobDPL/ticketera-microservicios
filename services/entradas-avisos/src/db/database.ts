import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { MessagingDatabase } from '@ticketera/messaging';
import { Kysely, PostgresDialect, type Generated } from 'kysely';
import { Pool } from 'pg';

export interface Database extends MessagingDatabase {
  tickets: {
    id: string;
    reservation_id: string;
    seat_id: string;
    seat_label: string;
    owner_email: string;
    event_id: string;
    event_name: string;
    event_starts_at: Date;
    code: string;
    signature: string;
    issued_at: Generated<Date>;
    used_at: Date | null;
    demo_expired: Generated<boolean>;
    demo_expired_at: Date | null;
  };
  notifications: {
    id: string;
    reservation_id: string;
    recipient: string;
    subject: string;
    body_text: string;
    body_html: string;
    status: Generated<'PENDING' | 'SENT' | 'FAILED'>;
    attempts: Generated<number>;
    last_error: string | null;
    created_at: Generated<Date>;
    sent_at: Date | null;
    /**
     * Nula para el primer intento; si no, el momento a partir del cual la
     * fila vuelve a ser elegible. Durante el envío (fuera de transacción)
     * actúa como una "ventana en vuelo" para que otra pasada no reclame la
     * misma fila (ver NotificationDispatcher.claim).
     */
    next_attempt_at: Date | null;
    /** Comprador y correlación de la compra, para las trazas de demo. */
    user_id: string | null;
    correlation_id: string | null;
  };
}

export class EntradasDatabase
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
    const logger = new Logger(EntradasDatabase.name);
    pool.on('error', (error) => {
      logger.warn({
        err: error,
        msg: 'Se perdió una conexión ociosa a PostgreSQL',
      });
    });
    // `pool.on('error', ...)` solo cubre las conexiones ociosas del pool.
    // Una conexión prestada (en uso dentro de una transacción) que falla a
    // mitad de camino emite 'error' en el cliente mismo; sin este listener
    // ese evento queda sin manejar y tumba el proceso entero.
    pool.on('connect', (client) => {
      client.on('error', (error) => {
        logger.warn({
          err: error,
          msg: 'Se perdió una conexión prestada a PostgreSQL',
        });
      });
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.destroy();
  }
}
