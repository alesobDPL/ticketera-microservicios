import { randomUUID } from 'node:crypto';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { sql, type Kysely } from 'kysely';
import { EntradasDatabase } from '../src/db/database';
import { migrateDatabase } from '../src/db/migrate';
import * as notificationTrace from '../src/db/migrations/0003_notification_trace';

jest.setTimeout(120_000);

function ticket() {
  return {
    id: randomUUID(),
    reservation_id: randomUUID(),
    seat_id: 'F7',
    seat_label: 'F7',
    owner_email: 'guest@demo.local',
    event_id: randomUUID(),
    event_name: 'Gala de Verano',
    event_starts_at: new Date('2028-01-22T23:00:00Z'),
    code: 'TK-3F9A0C1B',
    signature: 'x'.repeat(43),
  };
}

function notification() {
  return {
    id: randomUUID(),
    reservation_id: randomUUID(),
    recipient: 'guest@demo.local',
    subject: 'Tus entradas',
    body_text: 'Gala de Verano',
    body_html: '<p>Gala de Verano</p>',
  };
}

describe('Migraciones de entradas y avisos', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let db: EntradasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    db = new EntradasDatabase(postgres.getConnectionUri());
    await migrateDatabase(db);
  });

  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      await postgres?.stop();
    }
  });

  it('rechaza una segunda entrada de la misma reserva y asiento', async () => {
    const entry = ticket();
    const row = await db
      .insertInto('tickets')
      .values(entry)
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      ...entry,
      issued_at: expect.any(Date),
      used_at: null,
      demo_expired: false,
      demo_expired_at: null,
    });
    await expect(
      db
        .insertInto('tickets')
        .values({ ...entry, id: randomUUID() })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rechaza una segunda notificación de la misma reserva', async () => {
    const email = notification();
    const row = await db
      .insertInto('notifications')
      .values(email)
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      ...email,
      status: 'PENDING',
      attempts: 0,
      last_error: null,
      created_at: expect.any(Date),
      sent_at: null,
      next_attempt_at: null,
      user_id: null,
      correlation_id: null,
    });
    await expect(
      db
        .insertInto('notifications')
        .values({ ...email, id: randomUUID() })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rechaza el estado SENDING', async () => {
    await expect(
      db
        .insertInto('notifications')
        .values({ ...notification(), status: sql`'SENDING'` })
        .execute(),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('crea las tablas compartidas y puede ejecutar de nuevo el migrador', async () => {
    await migrateDatabase(db);
    expect(await db.selectFrom('outbox').selectAll().execute()).toEqual([]);
    expect(
      await db.selectFrom('processed_messages').selectAll().execute(),
    ).toEqual([]);
  });

  it('crea los índices de entradas por dueño y notificaciones pendientes', async () => {
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes
      where schemaname = 'public' and tablename in ('tickets', 'notifications')
    `.execute(db);
    expect(rows).toEqual(
      expect.arrayContaining([
        { indexdef: expect.stringContaining('(owner_email, issued_at)') },
        {
          indexdef: expect.stringMatching(
            /\(created_at\) WHERE \(status = 'PENDING'::text\)/,
          ),
        },
        {
          indexdef: expect.stringMatching(
            /\(next_attempt_at\) WHERE \(status = 'PENDING'::text\)/,
          ),
        },
      ]),
    );
  });

  it('agrega next_attempt_at a notifications (migración 0002) y la deja nula por defecto', async () => {
    const email = notification();
    const row = await db
      .insertInto('notifications')
      .values(email)
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(row.next_attempt_at).toBeNull();

    const updated = await db
      .updateTable('notifications')
      .set({ next_attempt_at: new Date('2030-01-01T00:00:00.000Z') })
      .where('id', '=', email.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(updated.next_attempt_at).toEqual(new Date('2030-01-01T00:00:00.000Z'));
  });

  it('la 0003 corre sobre notificaciones existentes y su down la revierte', async () => {
    const schema = db as unknown as Kysely<unknown>;
    const columns = async () => (await sql<{ column_name: string; data_type: string; is_nullable: string }>`
      select column_name, data_type, is_nullable from information_schema.columns
      where table_name = 'notifications' and column_name in ('user_id', 'correlation_id')
      order by column_name
    `.execute(db)).rows;
    const added = [
      { column_name: 'correlation_id', data_type: 'uuid', is_nullable: 'YES' },
      { column_name: 'user_id', data_type: 'uuid', is_nullable: 'YES' },
    ];

    // Vuelve al esquema anterior a la 0003 y deja una notificación previa.
    await notificationTrace.down(schema);
    expect(await columns()).toEqual([]);
    const email = notification();
    await db.insertInto('notifications').values(email).execute();
    const stored = () => db.selectFrom('notifications').selectAll()
      .where('id', '=', email.id).executeTakeFirstOrThrow();

    await notificationTrace.up(schema);
    expect(await columns()).toEqual(added);
    await expect(stored()).resolves.toMatchObject({ user_id: null, correlation_id: null });

    await notificationTrace.down(schema);
    expect(await columns()).toEqual([]);
    await expect(stored()).resolves.toMatchObject({ recipient: email.recipient });

    await notificationTrace.up(schema);
  });
});
