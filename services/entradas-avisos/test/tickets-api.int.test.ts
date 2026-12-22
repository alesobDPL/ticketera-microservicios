import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  EmailPreviewResponseSchema,
  INTERNAL_USER_EMAIL_HEADER,
  TicketListResponseSchema,
  TicketResponseSchema,
  TicketVerifyResponseSchema,
} from '@ticketera/contracts';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import request from 'supertest';
import { readConfig } from '../src/config';
import { EntradasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { readableCode, signTicket } from '../src/tickets/ticket-code';

jest.setTimeout(240_000);

const TICKET_HMAC_SECRET = 'x'.repeat(32);

interface TicketOverrides {
  id?: string;
  reservation_id?: string;
  seat_id?: string;
  seat_label?: string;
  owner_email?: string;
  event_id?: string;
  event_name?: string;
  event_starts_at?: Date;
  used_at?: Date | null;
  demo_expired?: boolean;
  demo_expired_at?: Date | null;
}

function ticketValues(overrides: TicketOverrides = {}) {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    reservation_id: overrides.reservation_id ?? randomUUID(),
    seat_id: overrides.seat_id ?? 'seat-f7',
    seat_label: overrides.seat_label ?? 'F7',
    owner_email: overrides.owner_email ?? 'compradora@demo.local',
    event_id: overrides.event_id ?? randomUUID(),
    event_name: overrides.event_name ?? 'Gala de Verano',
    event_starts_at: overrides.event_starts_at ?? new Date('2028-01-22T23:00:00Z'),
    code: readableCode(id),
    signature: signTicket(TICKET_HMAC_SECRET, id).signature,
    used_at: overrides.used_at ?? null,
    demo_expired: overrides.demo_expired ?? false,
    demo_expired_at: overrides.demo_expired_at ?? null,
  };
}

interface NotificationOverrides {
  reservation_id?: string;
  recipient?: string;
  subject?: string;
  body_text?: string;
  body_html?: string;
}

function notificationValues(overrides: NotificationOverrides = {}) {
  return {
    id: randomUUID(),
    reservation_id: overrides.reservation_id ?? randomUUID(),
    recipient: overrides.recipient ?? 'compradora@demo.local',
    subject: overrides.subject ?? 'Tus entradas para Gala de Verano',
    body_text: overrides.body_text ?? 'Asiento F7 · TK-00000000',
    body_html: overrides.body_html ?? '<p>Asiento F7 · TK-00000000</p>',
  };
}

describe('Rutas internas de entradas y vista previa del correo', () => {
  let postgres: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestExpressApplication;
  let db: EntradasDatabase;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    rabbit = await new RabbitMQContainer('rabbitmq:4-management-alpine').start();
    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      RABBITMQ_URL: rabbit.getAmqpUrl(),
      SMTP_URL: 'smtp://127.0.0.1:1',
      TICKET_HMAC_SECRET,
      LOG_LEVEL: 'silent',
    });
    app = await createApp(config);
    await app.init();
    db = app.get(EntradasDatabase);
  }, 240_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([rabbit?.stop(), postgres?.stop()]);
    }
  });

  beforeEach(async () => {
    await db.deleteFrom('notifications').execute();
    await db.deleteFrom('tickets').execute();
  });

  async function insertTicket(overrides: TicketOverrides = {}) {
    return db
      .insertInto('tickets')
      .values(ticketValues(overrides))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async function insertNotification(overrides: NotificationOverrides = {}) {
    return db
      .insertInto('notifications')
      .values(notificationValues(overrides))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  it('el dueño lista sus entradas con QR y nadie ve ni usa una entrada ajena', async () => {
    const ownerEmail = 'duena@demo.local';
    const reservationId = randomUUID();
    const first = await insertTicket({
      owner_email: ownerEmail,
      reservation_id: reservationId,
      seat_id: 'seat-f7',
      seat_label: 'F7',
    });
    const second = await insertTicket({
      owner_email: ownerEmail,
      reservation_id: reservationId,
      seat_id: 'seat-f8',
      seat_label: 'F8',
    });

    const listResponse = await request(app.getHttpServer())
      .get('/tickets')
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(200);
    expect(TicketListResponseSchema.safeParse(listResponse.body).success).toBe(true);
    expect(listResponse.body.tickets).toHaveLength(2);
    // Ordenadas por issued_at (orden de inserción) y luego por etiqueta de asiento: F7 antes que F8.
    expect(listResponse.body.tickets.map((ticket: { seat: { label: string } }) => ticket.seat.label)).toEqual([
      'F7',
      'F8',
    ]);
    for (const ticket of listResponse.body.tickets) {
      expect(ticket.qrImage).toMatch(/^data:image\/png;base64,/);
      expect(ticket.qrPayload).toEqual(expect.stringMatching(/^TKT1\./));
    }

    const otherEmail = 'otra-persona@demo.local';
    const emptyList = await request(app.getHttpServer())
      .get('/tickets')
      .set(INTERNAL_USER_EMAIL_HEADER, otherEmail)
      .expect(200);
    expect(emptyList.body.tickets).toEqual([]);

    const detailOwner = await request(app.getHttpServer())
      .get(`/tickets/${first.id}`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(200);
    expect(TicketResponseSchema.safeParse(detailOwner.body).success).toBe(true);

    const detailOther = await request(app.getHttpServer())
      .get(`/tickets/${first.id}`)
      .set(INTERNAL_USER_EMAIL_HEADER, otherEmail)
      .expect(404);
    expect(detailOther.body.error.code).toBe('ticket_not_found');

    const verifyOther = await request(app.getHttpServer())
      .post(`/tickets/${second.id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, otherEmail)
      .send({ qrPayload: signTicket(TICKET_HMAC_SECRET, second.id).qrPayload })
      .expect(404);
    expect(verifyOther.body.error.code).toBe('ticket_not_found');
  });

  it('verify con el qrPayload propio da válida y luego ya usada con el mismo usedAt', async () => {
    const ownerEmail = 'valida@demo.local';
    const ticket = await insertTicket({ owner_email: ownerEmail });
    const { qrPayload } = signTicket(TICKET_HMAC_SECRET, ticket.id);

    const first = await request(app.getHttpServer())
      .post(`/tickets/${ticket.id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload })
      .expect(200);
    expect(TicketVerifyResponseSchema.safeParse(first.body).success).toBe(true);
    expect(first.body.result).toBe('valid');
    expect(first.body.usedAt).toEqual(expect.any(String));

    const second = await request(app.getHttpServer())
      .post(`/tickets/${ticket.id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload })
      .expect(200);
    expect(second.body.result).toBe('already_used');
    expect(second.body.usedAt).toBe(first.body.usedAt);
  });

  it('dos verify concurrentes de la misma entrada dan exactamente un valid y un already_used', async () => {
    const ownerEmail = 'concurrencia@demo.local';
    const ticket = await insertTicket({ owner_email: ownerEmail });
    const { qrPayload } = signTicket(TICKET_HMAC_SECRET, ticket.id);

    const [a, b] = await Promise.all([
      request(app.getHttpServer())
        .post(`/tickets/${ticket.id}/verify`)
        .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
        .send({ qrPayload }),
      request(app.getHttpServer())
        .post(`/tickets/${ticket.id}/verify`)
        .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
        .send({ qrPayload }),
    ]);

    const results = [a.body.result, b.body.result].sort();
    expect(results).toEqual(['already_used', 'valid']);
    expect(a.body.usedAt).toBe(b.body.usedAt);

    const row = await db
      .selectFrom('tickets')
      .selectAll()
      .where('id', '=', ticket.id)
      .executeTakeFirstOrThrow();
    expect(row.used_at).not.toBeNull();
  });

  it('verify de una entrada con el qrPayload de otra propia da invalid y ninguna queda usada', async () => {
    const ownerEmail = 'dos-entradas@demo.local';
    const reservationId = randomUUID();
    const a = await insertTicket({
      owner_email: ownerEmail,
      reservation_id: reservationId,
      seat_id: 'seat-f7',
      seat_label: 'F7',
    });
    const b = await insertTicket({
      owner_email: ownerEmail,
      reservation_id: reservationId,
      seat_id: 'seat-f8',
      seat_label: 'F8',
    });
    const { qrPayload: qrPayloadB } = signTicket(TICKET_HMAC_SECRET, b.id);

    const response = await request(app.getHttpServer())
      .post(`/tickets/${a.id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload: qrPayloadB })
      .expect(200);
    expect(response.body.result).toBe('invalid');
    expect(response.body.usedAt).toBeNull();

    const rows = await db
      .selectFrom('tickets')
      .selectAll()
      .where('id', 'in', [a.id, b.id])
      .execute();
    expect(rows.every((row) => row.used_at === null)).toBe(true);
  });

  it('una entrada vencida no tiene QR y verify da demo_expired sin marcarla usada', async () => {
    const ownerEmail = 'vencida@demo.local';
    const ticket = await insertTicket({
      owner_email: ownerEmail,
      demo_expired: true,
      demo_expired_at: new Date(),
    });
    const { qrPayload } = signTicket(TICKET_HMAC_SECRET, ticket.id);

    const detail = await request(app.getHttpServer())
      .get(`/tickets/${ticket.id}`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(200);
    expect(detail.body.ticket.qrPayload).toBeNull();
    expect(detail.body.ticket.qrImage).toBeNull();
    expect(detail.body.ticket.demoExpired).toBe(true);

    const verifyResponse = await request(app.getHttpServer())
      .post(`/tickets/${ticket.id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload })
      .expect(200);
    expect(verifyResponse.body.result).toBe('demo_expired');
    expect(verifyResponse.body.usedAt).toBeNull();

    const row = await db
      .selectFrom('tickets')
      .selectAll()
      .where('id', '=', ticket.id)
      .executeTakeFirstOrThrow();
    expect(row.used_at).toBeNull();
  });

  it('la vista previa del correo es del dueño por el recipient guardado; otro correo da 404', async () => {
    const recipient = 'correo@demo.local';
    const reservationId = randomUUID();
    await insertNotification({ reservation_id: reservationId, recipient });

    const response = await request(app.getHttpServer())
      .get(`/reservations/${reservationId}/email`)
      .set(INTERNAL_USER_EMAIL_HEADER, recipient)
      .expect(200);
    expect(EmailPreviewResponseSchema.safeParse(response.body).success).toBe(true);
    expect(response.body.email).toMatchObject({
      reservationId,
      to: recipient,
      status: 'PENDING',
      sentAt: null,
    });

    const otherResponse = await request(app.getHttpServer())
      .get(`/reservations/${reservationId}/email`)
      .set(INTERNAL_USER_EMAIL_HEADER, 'otra-persona@demo.local')
      .expect(404);
    expect(otherResponse.body.error.code).toBe('reservation_not_found');
  });

  it('sin x-user-email, o con un correo inválido, da 400 invalid_request en las cuatro rutas', async () => {
    const ticket = await insertTicket();
    const reservationId = randomUUID();

    const noHeader = await request(app.getHttpServer()).get('/tickets').expect(400);
    expect(noHeader.body.error.code).toBe('invalid_request');

    await request(app.getHttpServer())
      .get(`/tickets/${ticket.id}`)
      .set(INTERNAL_USER_EMAIL_HEADER, 'no-es-un-correo')
      .expect(400);

    await request(app.getHttpServer())
      .post(`/tickets/${ticket.id}/verify`)
      .send({ qrPayload: 'x' })
      .expect(400);

    await request(app.getHttpServer())
      .get(`/reservations/${reservationId}/email`)
      .expect(400);
  });
});
