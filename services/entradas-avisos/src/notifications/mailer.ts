import { Inject, Injectable } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';

import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';

export interface MailAttachment {
  cid: string;
  content: Buffer;
  contentType: string;
  filename: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments: MailAttachment[];
}

/**
 * Tiempos de espera explícitos y sensiblemente más cortos que los valores
 * por defecto de nodemailer (2 min de conexión, 30 s de saludo y 10 min de
 * socket): un SMTP lento o colgado no debe poder mantener la llamada a
 * `send()` abierta más tiempo que el `idle_in_transaction_session_timeout`
 * del pool de Postgres, y `send()` ya corre fuera de cualquier transacción.
 */
const CONNECTION_TIMEOUT_MS = 3_000;
const GREETING_TIMEOUT_MS = 3_000;
const SOCKET_TIMEOUT_MS = 5_000;

/**
 * Envoltorio delgado sobre nodemailer. No reintenta ni gestiona colas: eso
 * es responsabilidad de NotificationDispatcher.
 */
@Injectable()
export class Mailer {
  private readonly transporter: Transporter;

  constructor(@Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig) {
    this.transporter = createTransport({
      url: this.config.SMTP_URL,
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: GREETING_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.config.MAIL_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: message.attachments.map((attachment) => ({
        cid: attachment.cid,
        content: attachment.content,
        contentType: attachment.contentType,
        filename: attachment.filename,
      })),
    });
  }
}
