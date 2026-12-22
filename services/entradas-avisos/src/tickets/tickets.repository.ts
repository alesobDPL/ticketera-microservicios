import { Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import { EntradasDatabase, type Database } from '../db/database';

export type TicketRow = Selectable<Database['tickets']>;
export type NotificationRow = Selectable<Database['notifications']>;

@Injectable()
export class TicketsRepository {
  constructor(private readonly db: EntradasDatabase) {}

  async listByOwner(ownerEmail: string, reservationId?: string): Promise<TicketRow[]> {
    let query = this.db.selectFrom('tickets').selectAll().where('owner_email', '=', ownerEmail);
    if (reservationId) {
      query = query.where('reservation_id', '=', reservationId);
    }
    return query.orderBy('issued_at', 'asc').orderBy('seat_label', 'asc').execute();
  }

  async findByIdAndOwner(id: string, ownerEmail: string): Promise<TicketRow | undefined> {
    return this.db
      .selectFrom('tickets')
      .selectAll()
      .where('id', '=', id)
      .where('owner_email', '=', ownerEmail)
      .executeTakeFirst();
  }

  /**
   * UPDATE atómico (decisión 8): marca la entrada como usada solo si sigue sin usar
   * y no está vencida. Devuelve la fila actualizada si esta llamada ganó la carrera,
   * o `undefined` si ya estaba usada (o vencida) cuando llegó el UPDATE.
   */
  async markUsed(id: string, ownerEmail: string): Promise<{ used_at: Date | null } | undefined> {
    return this.db
      .updateTable('tickets')
      .set({ used_at: sql`now()` })
      .where('id', '=', id)
      .where('owner_email', '=', ownerEmail)
      .where('used_at', 'is', null)
      .where('demo_expired', '=', false)
      .returning('used_at')
      .executeTakeFirst();
  }

  async findNotificationForOwner(
    reservationId: string,
    recipient: string,
  ): Promise<NotificationRow | undefined> {
    return this.db
      .selectFrom('notifications')
      .selectAll()
      .where('reservation_id', '=', reservationId)
      .where('recipient', '=', recipient)
      .executeTakeFirst();
  }
}
