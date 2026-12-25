import {
  Injectable,
  Inject,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { DemoTelemetry, TraceInput } from '@ticketera/messaging';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';
import { EntradasDatabase } from '../db/database';
import { DEMO_TELEMETRY } from '../telemetry';
import { qrPng } from '../tickets/qr-image';
import { signTicket } from '../tickets/ticket-code';
import { Mailer } from './mailer';

const MAX_ATTEMPTS = 5;

/**
 * Ventana "en vuelo": al reclamar una fila le adelantamos `next_attempt_at`
 * esta cantidad de tiempo, para que ninguna otra pasada pueda reclamarla de
 * nuevo mientras el correo se envía fuera de cualquier transacción. Debe
 * ser mayor que la suma de los tiempos de espera de `Mailer` con margen.
 */
const IN_FLIGHT_LEASE_MS = 30_000;

/**
 * Espera creciente entre reintentos (índice 0 = tras el 1er intento
 * fallido, ... índice 3 = tras el 4º). Tras el 5º intento fallido no hay
 * espera: la notificación pasa directamente a FAILED.
 */
const RETRY_DELAYS_MS = [10_000, 30_000, 120_000, 300_000];

interface ClaimedTicket {
  id: string;
  code: string;
}

interface ClaimedNotification {
  id: string;
  reservationId: string;
  recipient: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attempts: number;
  /** true si ya se marcó FAILED dentro de claim() (destinatario no permitido). */
  rejected: boolean;
  tickets: ClaimedTicket[];
  userId: string | null;
  correlationId: string | null;
}

/**
 * Despacha notificaciones `PENDING`: reclama una fila con
 * `FOR UPDATE SKIP LOCKED` en una transacción corta, arma los adjuntos QR
 * de cada entrada de la reserva (el `cid` es el `id` del ticket, igual al
 * que referencia `body_html` desde la plantilla) y envía el correo **fuera**
 * de cualquier transacción abierta; el resultado (SENT, o PENDING/FAILED
 * con la espera creciente) se guarda en una segunda transacción corta.
 * Corre en un intervalo propio, separado de la transacción del consumidor
 * de RabbitMQ, con una guarda de no-solape: si la pasada anterior sigue en
 * curso, la siguiente se omite en vez de lanzarse en paralelo.
 */
@Injectable()
export class NotificationDispatcher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer: NodeJS.Timeout | undefined;
  private currentRun: Promise<number> | undefined;

  constructor(
    private readonly db: EntradasDatabase,
    private readonly mailer: Mailer,
    @Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig,
    @InjectPinoLogger(NotificationDispatcher.name)
    private readonly logger: PinoLogger,
    @Inject(DEMO_TELEMETRY) private readonly telemetry: DemoTelemetry,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.currentRun) return;
      this.currentRun = this.runOnce()
        .catch((error: unknown) => {
          this.logger.warn({ err: error }, 'Falló un ciclo del despachador de correos');
          return 0;
        })
        .finally(() => {
          this.currentRun = undefined;
        });
    }, this.config.NOTIFY_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.currentRun;
  }

  /**
   * Procesa cada notificación PENDING elegible una sola vez y devuelve
   * cuántas intentó. Una notificación que falla y vuelve a quedar PENDING
   * (para reintentar más adelante, cuando pase `next_attempt_at`) se
   * excluye del resto de esta misma llamada: si no, el mismo intento se
   * repetiría en un bucle cerrado hasta agotar los 5 intentos en una sola
   * corrida.
   */
  async runOnce(): Promise<number> {
    const attempted = new Set<string>();
    let processed = 0;
    while (await this.processNext(attempted)) {
      processed += 1;
    }
    return processed;
  }

  private async processNext(attempted: Set<string>): Promise<boolean> {
    const claimed = await this.claim(attempted);
    if (!claimed) {
      return false;
    }
    attempted.add(claimed.id);

    if (claimed.rejected) {
      this.trace(claimed, 'failed', 'No se pudo enviar el correo');
      return true;
    }

    try {
      const attachments = await Promise.all(
        claimed.tickets.map(async (ticket) => {
          const { qrPayload } = signTicket(this.config.TICKET_HMAC_SECRET, ticket.id);
          return {
            cid: ticket.id,
            content: await qrPng(qrPayload),
            contentType: 'image/png',
            filename: `entrada-${ticket.code}.png`,
          };
        }),
      );

      // Deliberadamente fuera de cualquier transacción abierta: un SMTP
      // lento no debe poder mantener una conexión a Postgres prestada por
      // más tiempo que su `idle_in_transaction_session_timeout`.
      await this.mailer.send({
        to: claimed.recipient,
        subject: claimed.subject,
        text: claimed.bodyText,
        html: claimed.bodyHtml,
        attachments,
      });

      await this.markSent(claimed.id);
      this.trace(claimed, 'ok', 'Correo enviado');
      this.logger.info({ reservationId: claimed.reservationId }, 'Correo enviado');
    } catch (error) {
      const delayMs = await this.markFailed(claimed.id, claimed.attempts, error);
      if (delayMs === null) {
        this.trace(claimed, 'failed', 'No se pudo enviar el correo');
      } else {
        this.trace(claimed, 'retry', `El correo falló. Reintento en ${delayMs / 1000} s`);
      }
    }

    return true;
  }

  /**
   * Reclama la próxima notificación PENDING elegible (sin excluidas, con
   * `next_attempt_at` nula o ya vencida) en una transacción corta. Si el
   * destinatario no está permitido la marca FAILED ahí mismo. En otro
   * caso, le adelanta `next_attempt_at` (ventana "en vuelo") para que
   * ninguna otra pasada la reclame mientras el correo se envía, y lee los
   * tickets de la reserva para armar los adjuntos.
   */
  private async claim(excluded: Set<string>): Promise<ClaimedNotification | undefined> {
    return this.db.transaction().execute(async (trx) => {
      let query = trx
        .selectFrom('notifications')
        .selectAll()
        .where('status', '=', 'PENDING')
        .where((eb) =>
          eb.or([eb('next_attempt_at', 'is', null), eb('next_attempt_at', '<=', new Date())]),
        )
        .orderBy('created_at', 'asc')
        .limit(1)
        .forUpdate()
        .skipLocked();
      if (excluded.size > 0) {
        query = query.where('id', 'not in', [...excluded]);
      }
      const notification = await query.executeTakeFirst();

      if (!notification) {
        return undefined;
      }

      if (!notification.recipient.endsWith('@demo.local')) {
        await trx
          .updateTable('notifications')
          .set({ status: 'FAILED', last_error: 'recipient_not_allowed' })
          .where('id', '=', notification.id)
          .execute();
        return {
          id: notification.id,
          reservationId: notification.reservation_id,
          recipient: notification.recipient,
          subject: notification.subject,
          bodyText: notification.body_text,
          bodyHtml: notification.body_html,
          attempts: notification.attempts,
          rejected: true,
          tickets: [],
          userId: notification.user_id,
          correlationId: notification.correlation_id,
        };
      }

      await trx
        .updateTable('notifications')
        .set({ next_attempt_at: new Date(Date.now() + IN_FLIGHT_LEASE_MS) })
        .where('id', '=', notification.id)
        .execute();

      const tickets = await trx
        .selectFrom('tickets')
        .select(['id', 'code'])
        .where('reservation_id', '=', notification.reservation_id)
        .execute();

      return {
        id: notification.id,
        reservationId: notification.reservation_id,
        recipient: notification.recipient,
        subject: notification.subject,
        bodyText: notification.body_text,
        bodyHtml: notification.body_html,
        attempts: notification.attempts,
        rejected: false,
        tickets,
        userId: notification.user_id,
        correlationId: notification.correlation_id,
      };
    });
  }

  /** Las notificaciones sin comprador (anteriores a la 0003) no dejan traza. */
  private trace(
    { userId, correlationId, reservationId }: ClaimedNotification,
    status: TraceInput['status'],
    detail: string,
  ): void {
    if (!userId || !correlationId) return;
    this.telemetry.trace({ step: 'avisos', status, detail, userId, correlationId, reservationId });
  }

  private async markSent(id: string): Promise<void> {
    await this.db
      .updateTable('notifications')
      .set({ status: 'SENT', sent_at: new Date(), next_attempt_at: null })
      .where('id', '=', id)
      .execute();
  }

  /** Devuelve la espera hasta el próximo intento, o `null` si ya no habrá otro. */
  private async markFailed(id: string, previousAttempts: number, error: unknown): Promise<number | null> {
    const attempts = previousAttempts + 1;
    const last_error = errorCodeOf(error);

    if (attempts >= MAX_ATTEMPTS) {
      await this.db
        .updateTable('notifications')
        .set({ status: 'FAILED', attempts, last_error, next_attempt_at: null })
        .where('id', '=', id)
        .execute();
      return null;
    }

    const delayMs = RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    await this.db
      .updateTable('notifications')
      .set({
        status: 'PENDING',
        attempts,
        last_error,
        next_attempt_at: new Date(Date.now() + delayMs),
      })
      .where('id', '=', id)
      .execute();
    return delayMs;
  }
}

/** Extrae solo un código de error, nunca el mensaje SMTP completo. */
function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === 'string' && code.length > 0) return code;
    if (typeof name === 'string' && name.length > 0) return name;
  }
  return 'unknown_error';
}
