import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { GatewayDatabase } from '../db/database';
import { guestName } from './guest-names';

const publicColumns = ['id', 'name', 'type'] as const;

@Injectable()
export class UsersRepository {
  constructor(private readonly db: GatewayDatabase) {}

  async createGuest() {
    const id = randomUUID();
    return this.db
      .insertInto('users')
      .values({
        id,
        type: 'guest',
        name: guestName(),
        email: `guest-${id}@demo.local`,
        password_hash: null,
      })
      .returning(publicColumns)
      .executeTakeFirstOrThrow();
  }

  findById(id: string) {
    return this.db
      .selectFrom('users')
      .select([...publicColumns, 'email'])
      .where('id', '=', id)
      .executeTakeFirst();
  }

  findFixedByEmail(email: string) {
    return this.db
      .selectFrom('users')
      .select([...publicColumns, 'password_hash'])
      .where('type', '=', 'fixed')
      .where('email', '=', email)
      .executeTakeFirst();
  }
}
