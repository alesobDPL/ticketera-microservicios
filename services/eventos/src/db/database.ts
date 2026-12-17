import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

export interface Database {
  venues: {
    id: string;
    name: string;
    city: string;
    aisle_after: number;
  };
  events: {
    id: string;
    name: string;
    starts_at: Date;
    venue_id: string;
    price_clp: number;
    featured: boolean;
  };
  seats: {
    venue_id: string;
    seat_id: string;
    row: string;
    number: number;
    label: string;
  };
}

export class CatalogDatabase
  extends Kysely<Database>
  implements OnApplicationShutdown
{
  constructor(connectionString: string) {
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 2_000,
      options: '-c statement_timeout=1000',
      query_timeout: 1500,
    });
    super({ dialect: new PostgresDialect({ pool }) });
    const logger = new Logger(CatalogDatabase.name);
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
