import {
  Injectable,
  Inject,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';
import { EntradasDatabase } from '../db/database';
import { qrPng } from '../tickets/qr-image';
import { signTicket } from '../tickets/ticket-code';
import { Mailer } from './mailer';

const MAX_ATTEMPTS = 5;

/**
 * Despacha notificaciones `PENDING`: reclama una fila con
 * `FOR UPDATE SKIP LOCKED`, arma los adjuntos QR de cada entrada de la
 * reserva (el `cid` es el `id` del ticket, igual al que referencia
 * `body_html` desde la plantilla) y envía el correo dentro de la misma
 * transacción que hizo el reclamo. Corre en un intervalo propio, separado
 * de la transacción del consumidor de RabbitMQ.
 */
@Injectable()
export class NotificationDispatcher
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: EntradasDatabase,
    private readonly mailer: Mailer,
    @Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig,
    @InjectPinoLogger(NotificationDispatcher.name)
    private readonly logger: PinoLogger,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.runOnce().catch((error: unknown) => {
        this.logger.warn({ err: error }, 'Falló un ciclo del despachador de correos');
      });
    }, this.config.NOTIFY_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Procesa cada notificación PENDING elegible una sola vez y devuelve
   * cuántas intentó. Una notificación que falla y vuelve a quedar PENDING
   * (para reintentar en un próximo ciclo) se excluye del resto de esta
   * misma llamada: si no, el mismo intento se repetiría en un bucle
   * cerrado hasta agotar los 5 intentos en una sola corrida.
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
    return this.db.transaction().execute(async (trx) => {
      let query = trx
        .selectFrom('notifications')
        .selectAll()
        .where('status', '=', 'PENDING')
        .orderBy('created_at', 'asc')
        .limit(1)
        .forUpdate()
        .skipLocked();
      if (attempted.size > 0) {
        query = query.where('id', 'not in', [...attempted]);
      }
      const notification = await query.executeTakeFirst();

      if (!notification) {
        return false;
      }
      attempted.add(notification.id);

      if (!notification.recipient.endsWith('@demo.local')) {
        await trx
          .updateTable('notifications')
          .set({ status: 'FAILED', last_error: 'recipient_not_allowed' })
          .where('id', '=', notification.id)
          .execute();
        return true;
      }

      const tickets = await trx
        .selectFrom('tickets')
        .select(['id'])
        .where('reservation_id', '=', notification.reservation_id)
        .execute();

      try {
        const attachments = await Promise.all(
          tickets.map(async (ticket) => {
            const { qrPayload } = signTicket(this.config.TICKET_HMAC_SECRET, ticket.id);
            return { cid: ticket.id, content: await qrPng(qrPayload) };
          }),
        );

        await this.mailer.send({
          to: notification.recipient,
          subject: notification.subject,
          text: notification.body_text,
          html: notification.body_html,
          attachments,
        });

        await trx
          .updateTable('notifications')
          .set({ status: 'SENT', sent_at: new Date() })
          .where('id', '=', notification.id)
          .execute();

        this.logger.info({ reservationId: notification.reservation_id }, 'Correo enviado');
      } catch (error) {
        const attempts = notification.attempts + 1;
        const status = attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING';
        await trx
          .updateTable('notifications')
          .set({ status, attempts, last_error: errorCodeOf(error) })
          .where('id', '=', notification.id)
          .execute();
      }

      return true;
    });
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
