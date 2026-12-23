import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createTcpServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { readConfig } from '../src/config';
import { EntradasDatabase } from '../src/db/database';
import { createApp } from '../src/main';
import { NotificationDispatcher } from '../src/notifications/notification.dispatcher';
import { readableCode, signTicket } from '../src/tickets/ticket-code';

jest.setTimeout(240_000);

const TICKET_HMAC_SECRET = 'x'.repeat(32);
// El timer automático queda efectivamente deshabilitado: las pruebas llaman
// runOnce() manualmente para controlar el timing con precisión.
const NOTIFY_INTERVAL_MS = 3_600_000;

interface MailpitAttachment {
  ContentID: string;
  ContentType: string;
  FileName: string;
}

interface MailpitSummary {
  ID: string;
  To: Array<{ Address: string }>;
  Subject: string;
}

interface MailpitDetail {
  // Mailpit separa los adjuntos "sueltos" (Attachments) de las imágenes
  // referenciadas por cid desde el HTML (Inline). El QR del correo es de
  // este segundo tipo: nodemailer lo marca como `inline` automáticamente
  // en cuanto el adjunto declara `contentType: image/*` junto con `cid`
  // (ver Mailer.send / mail-composer de nodemailer), que es justamente lo
  // que agrega CA6.
  Inline: MailpitAttachment[];
}

async function freePort(): Promise<number> {
  const server = createTcpServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Puerto de prueba no disponible');
    }
    return address.port;
  } finally {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  }
}

async function eventually<T>(
  read: () => T | Promise<T>,
  description: string,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + 20_000;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(`Tiempo agotado al esperar ${description}`);
}

async function startMailpit(smtpPort: number, httpPort: number): Promise<StartedTestContainer> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await new GenericContainer('axllent/mailpit:v1')
        .withExposedPorts(
          { container: 1025, host: smtpPort },
          { container: 8025, host: httpPort },
        )
        .withWaitStrategy(Wait.forHttp('/', 8025))
        .withStartupTimeout(60_000)
        .start();
    } catch (error) {
      lastError = error;
      await delay(500);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No se pudo iniciar Mailpit');
}

describe('Despachador de correos a Mailpit', () => {
  let postgres: StartedPostgreSqlContainer;
  let mailpit: StartedTestContainer;
  let mailpitRunning = true;
  let smtpPort: number;
  let httpPort: number;
  let app: NestExpressApplication;
  let db: EntradasDatabase;
  let dispatcher: NotificationDispatcher;

  beforeAll(async () => {
    postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
    smtpPort = await freePort();
    httpPort = await freePort();
    mailpit = await startMailpit(smtpPort, httpPort);

    const config = readConfig({
      DATABASE_URL: postgres.getConnectionUri(),
      RABBITMQ_URL: 'amqp://127.0.0.1:1',
      SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
      TICKET_HMAC_SECRET,
      NOTIFY_INTERVAL_MS: String(NOTIFY_INTERVAL_MS),
      LOG_LEVEL: 'info',
    });
    app = await createApp(config);
    await app.init();
    db = app.get(EntradasDatabase);
    dispatcher = app.get(NotificationDispatcher);
  }, 240_000);

  beforeEach(async () => {
    await db.deleteFrom('notifications').execute();
    await db.deleteFrom('tickets').execute();
    if (!mailpitRunning) {
      mailpit = await startMailpit(smtpPort, httpPort);
      mailpitRunning = true;
    }
    await fetch(`http://127.0.0.1:${httpPort}/api/v1/messages`, { method: 'DELETE' });
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await Promise.all([
        mailpitRunning ? mailpit?.stop() : Promise.resolve(),
        postgres?.stop(),
      ]);
    }
  });

  async function seedTicket(reservationId: string, seatLabel: string): Promise<string> {
    const id = randomUUID();
    const { signature } = signTicket(TICKET_HMAC_SECRET, id);
    await db
      .insertInto('tickets')
      .values({
        id,
        reservation_id: reservationId,
        seat_id: `seat-${id}`,
        seat_label: seatLabel,
        owner_email: 'comprador@demo.local',
        event_id: randomUUID(),
        event_name: 'Gala de Verano',
        event_starts_at: new Date('2028-01-22T23:00:00.000Z'),
        code: readableCode(id),
        signature,
      })
      .execute();
    return id;
  }

  async function seedNotification(params: {
    reservationId: string;
    recipient: string;
    ticketIds: string[];
  }): Promise<string> {
    const id = randomUUID();
    const html = `<html><body>${params.ticketIds
      .map((ticketId) => `<img src="cid:${ticketId}" alt="QR" />`)
      .join('')}</body></html>`;
    await db
      .insertInto('notifications')
      .values({
        id,
        reservation_id: params.reservationId,
        recipient: params.recipient,
        subject: 'Tus entradas para Gala de Verano',
        body_text: 'Adjuntamos tus entradas.',
        body_html: html,
      })
      .execute();
    return id;
  }

  async function mailpitMessages(): Promise<MailpitSummary[]> {
    const response = await fetch(`http://127.0.0.1:${httpPort}/api/v1/messages`);
    const body = (await response.json()) as { messages: MailpitSummary[] };
    return body.messages;
  }

  async function mailpitMessage(id: string): Promise<MailpitDetail> {
    const response = await fetch(`http://127.0.0.1:${httpPort}/api/v1/message/${id}`);
    return (await response.json()) as MailpitDetail;
  }

  it('envía el correo con los QR adjuntos y marca la notificación como SENT', async () => {
    const reservationId = randomUUID();
    const ticketA = await seedTicket(reservationId, 'F1');
    const ticketB = await seedTicket(reservationId, 'F2');
    const notificationId = await seedNotification({
      reservationId,
      recipient: 'comprador@demo.local',
      ticketIds: [ticketA, ticketB],
    });

    const processed = await dispatcher.runOnce();
    expect(processed).toBe(1);

    const notification = await db
      .selectFrom('notifications')
      .selectAll()
      .where('id', '=', notificationId)
      .executeTakeFirstOrThrow();
    expect(notification.status).toBe('SENT');
    expect(notification.sent_at).toBeInstanceOf(Date);

    const messages = await eventually(async () => {
      const found = await mailpitMessages();
      return found.length === 1 ? found : undefined;
    }, 'el correo en Mailpit');
    expect(messages).toHaveLength(1);
    expect(messages[0]?.To[0]?.Address).toBe('comprador@demo.local');
    expect(messages[0]?.Subject).toBe('Tus entradas para Gala de Verano');

    const detail = await mailpitMessage(messages[0]!.ID);
    const cids = detail.Inline.map((attachment) => attachment.ContentID).sort();
    expect(cids).toEqual([ticketA, ticketB].sort());
    // El QR debe reconocerse como imagen en cualquier cliente de correo:
    // contentType y filename explícitos en el adjunto (CA6). Mailpit los
    // clasifica como "Inline" (no "Attachments") precisamente porque ahora
    // declaran un contentType de imagen junto al cid.
    for (const attachment of detail.Inline) {
      expect(attachment.ContentType).toBe('image/png');
      expect(attachment.FileName).toMatch(/^entrada-TK-[0-9A-F]{8}\.png$/);
    }

    const secondRun = await dispatcher.runOnce();
    expect(secondRun).toBe(0);
    expect(await mailpitMessages()).toHaveLength(1);
  });

  it('con dos despachos concurrentes sobre una notificación, envía un solo correo', async () => {
    const reservationId = randomUUID();
    const ticketId = await seedTicket(reservationId, 'F1');
    await seedNotification({
      reservationId,
      recipient: 'concurrente@demo.local',
      ticketIds: [ticketId],
    });

    const [first, second] = await Promise.all([dispatcher.runOnce(), dispatcher.runOnce()]);
    expect(first + second).toBe(1);

    const messages = await eventually(async () => {
      const found = await mailpitMessages();
      return found.length > 0 ? found : undefined;
    }, 'el correo en Mailpit');
    expect(messages).toHaveLength(1);

    const notifications = await db
      .selectFrom('notifications')
      .selectAll()
      .where('reservation_id', '=', reservationId)
      .execute();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.status).toBe('SENT');
  });

  it('rechaza destinatarios fuera de @demo.local sin enviar correo', async () => {
    const reservationId = randomUUID();
    const ticketId = await seedTicket(reservationId, 'F1');
    const notificationId = await seedNotification({
      reservationId,
      recipient: 'alguien@ejemplo.com',
      ticketIds: [ticketId],
    });

    const processed = await dispatcher.runOnce();
    expect(processed).toBe(1);

    const notification = await db
      .selectFrom('notifications')
      .selectAll()
      .where('id', '=', notificationId)
      .executeTakeFirstOrThrow();
    expect(notification.status).toBe('FAILED');
    expect(notification.last_error).toBe('recipient_not_allowed');
    expect(notification.attempts).toBe(0);
    expect(await mailpitMessages()).toHaveLength(0);
  });

  it('si Mailpit está caído y se recupera dentro de la ventana de reintentos, envía el correo una sola vez (CA9)', async () => {
    const reservationId = randomUUID();
    const ticketId = await seedTicket(reservationId, 'F1');
    const notificationId = await seedNotification({
      reservationId,
      recipient: 'recupera@demo.local',
      ticketIds: [ticketId],
    });

    await mailpit.stop();
    mailpitRunning = false;

    const processedWhileDown = await dispatcher.runOnce();
    expect(processedWhileDown).toBe(1);

    const whileDown = await db
      .selectFrom('notifications')
      .selectAll()
      .where('id', '=', notificationId)
      .executeTakeFirstOrThrow();
    expect(whileDown.status).toBe('PENDING');
    expect(whileDown.attempts).toBe(1);
    expect(whileDown.last_error).toBeTruthy();
    expect(whileDown.last_error).not.toContain('recupera@demo.local');
    // El primer intento fallido deja la fila en espera (CA5): no es
    // elegible de nuevo hasta que venza next_attempt_at.
    expect(whileDown.next_attempt_at).toBeInstanceOf(Date);
    expect(whileDown.next_attempt_at!.getTime()).toBeGreaterThan(Date.now());
    expect(await dispatcher.runOnce()).toBe(0);

    mailpit = await startMailpit(smtpPort, httpPort);
    mailpitRunning = true;

    // Reintenta con temporizadores reales (sin fake timers) hasta que pasa
    // la espera creciente y Mailpit vuelve a estar disponible: el correo
    // debe salir exactamente una vez, nunca duplicado.
    const recovered = await eventually(async () => {
      const processed = await dispatcher.runOnce();
      if (processed === 0) return undefined;
      const row = await db
        .selectFrom('notifications')
        .selectAll()
        .where('id', '=', notificationId)
        .executeTakeFirstOrThrow();
      return row.status === 'SENT' ? row : undefined;
    }, 'el reintento tras la recuperación de Mailpit');
    expect(recovered.status).toBe('SENT');

    const messages = await eventually(async () => {
      const found = await mailpitMessages();
      return found.length === 1 ? found : undefined;
    }, 'el correo tras la recuperación de Mailpit');
    expect(messages).toHaveLength(1);
  });

  it('espera cada vez más entre reintentos y marca FAILED solo tras agotar los 5 intentos (CA8)', async () => {
    const reservationId = randomUUID();
    const ticketId = await seedTicket(reservationId, 'F1');
    const notificationId = await seedNotification({
      reservationId,
      recipient: 'persistente@demo.local',
      ticketIds: [ticketId],
    });

    await mailpit.stop();
    mailpitRunning = false;

    // Espera creciente esperada tras cada uno de los primeros 4 intentos
    // fallidos (índice 0 = tras el 1º, ... índice 3 = tras el 4º).
    const expectedDelaysMs = [10_000, 30_000, 120_000, 300_000];

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const startedAt = Date.now();
      const processed = await dispatcher.runOnce();
      expect(processed).toBe(1);

      const notification = await db
        .selectFrom('notifications')
        .selectAll()
        .where('id', '=', notificationId)
        .executeTakeFirstOrThrow();
      expect(notification.attempts).toBe(attempt);

      if (attempt < 5) {
        expect(notification.status).toBe('PENDING');
        const expectedNextAttemptAt = startedAt + expectedDelaysMs[attempt - 1]!;
        // Margen de tolerancia por el tiempo real que toma la propia
        // corrida (sin fake timers): basta con que la espera no sea menor
        // que la esperada.
        expect(notification.next_attempt_at).toBeInstanceOf(Date);
        expect(notification.next_attempt_at!.getTime()).toBeGreaterThanOrEqual(
          expectedNextAttemptAt - 500,
        );

        // Mientras no venza next_attempt_at, una pasada inmediata no debe
        // volver a reintentar esta misma fila.
        expect(await dispatcher.runOnce()).toBe(0);

        // Simula, sin fake timers, que ya pasó la espera creciente hasta
        // el próximo intento (esperar minutos reales haría la prueba
        // impracticable): se adelanta el dato guardado por el propio
        // despachador, no el reloj del proceso.
        await db
          .updateTable('notifications')
          .set({ next_attempt_at: new Date() })
          .where('id', '=', notificationId)
          .execute();
      } else {
        expect(notification.status).toBe('FAILED');
        expect(notification.next_attempt_at).toBeNull();
      }
    }

    // Deja Mailpit disponible otra vez para no afectar a otras pruebas.
    mailpit = await startMailpit(smtpPort, httpPort);
    mailpitRunning = true;
  });

  it(
    'no se cae ni duplica el correo si el SMTP está colgado (lento / sin saludo) (CA7)',
    async () => {
      const reservationId = randomUUID();
      const ticketId = await seedTicket(reservationId, 'F1');
      const notificationId = await seedNotification({
        reservationId,
        recipient: 'colgado@demo.local',
        ticketIds: [ticketId],
      });

      const hangingPort = await freePort();
      const hangingServer = createTcpServer((socket) => {
        // Acepta la conexión TCP pero nunca envía el saludo SMTP ("220 ...")
        // ni ningún otro dato: simula un servidor colgado para comprobar
        // que los tiempos de espera explícitos de nodemailer (CA2) evitan
        // que el despachador quede bloqueado.
        socket.on('error', () => {});
      });
      hangingServer.listen(hangingPort, '127.0.0.1');
      await once(hangingServer, 'listening');

      const hangingConfig = readConfig({
        DATABASE_URL: postgres.getConnectionUri(),
        RABBITMQ_URL: 'amqp://127.0.0.1:1',
        SMTP_URL: `smtp://127.0.0.1:${hangingPort}`,
        TICKET_HMAC_SECRET,
        NOTIFY_INTERVAL_MS: String(NOTIFY_INTERVAL_MS),
        LOG_LEVEL: 'info',
      });
      const hangingApp = await createApp(hangingConfig);
      await hangingApp.init();
      const hangingDispatcher = hangingApp.get(NotificationDispatcher);

      try {
        const startedAt = Date.now();
        const processed = await hangingDispatcher.runOnce();
        const elapsedMs = Date.now() - startedAt;

        expect(processed).toBe(1);
        // Los valores por defecto de nodemailer son de minutos; con los
        // tiempos explícitos y cortos del encargo, todo el ciclo (reclamo +
        // intento de envío + marcar el resultado) debe resolverse en
        // segundos, nunca quedarse colgado.
        expect(elapsedMs).toBeLessThan(15_000);
      } finally {
        await hangingApp.close();
        await new Promise<void>((resolve) => hangingServer.close(() => resolve()));
      }

      const afterHang = await db
        .selectFrom('notifications')
        .selectAll()
        .where('id', '=', notificationId)
        .executeTakeFirstOrThrow();
      expect(afterHang.status).toBe('PENDING');
      expect(afterHang.attempts).toBe(1);
      expect(afterHang.next_attempt_at).toBeInstanceOf(Date);
      expect(afterHang.next_attempt_at!.getTime()).toBeGreaterThan(Date.now());

      // El proceso sigue vivo (no se cayó): se puede seguir usando la
      // misma base de datos y el mismo despachador principal. Se adelanta
      // la espera para no tener que esperar minutos reales, y se comprueba
      // que el correo sale exactamente una vez (sin duplicados) una vez
      // que el SMTP vuelve a responder (Mailpit).
      await db
        .updateTable('notifications')
        .set({ next_attempt_at: new Date() })
        .where('id', '=', notificationId)
        .execute();

      const processedAfterRecovery = await dispatcher.runOnce();
      expect(processedAfterRecovery).toBe(1);

      const messages = await eventually(async () => {
        const found = await mailpitMessages();
        return found.length === 1 ? found : undefined;
      }, 'el correo enviado tras recuperarse del SMTP colgado');
      expect(messages).toHaveLength(1);
    },
    60_000,
  );
});
