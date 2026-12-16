import { Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { UserType } from '@ticketera/contracts';
import { Kysely, PostgresDialect, sql, type Generated } from 'kysely';
import { Pool } from 'pg';

export { sql };

export interface Database {
  users: {
    id: string;
    type: UserType;
    name: string;
    email: string;
    password_hash: string | null;
    created_at: Generated<Date>;
  };
}

export class GatewayDatabase
  extends Kysely<Database>
  implements OnApplicationShutdown
{
  constructor(connectionString: string) {
    const pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 2_000,
      statement_timeout: 1_000,
      query_timeout: 1_500,
    });
    super({ dialect: new PostgresDialect({ pool }) });
    const logger = new Logger(GatewayDatabase.name);
    pool.on('error', () => {
      logger.warn('Se perdió una conexión ociosa a PostgreSQL');
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.destroy();
  }
}
