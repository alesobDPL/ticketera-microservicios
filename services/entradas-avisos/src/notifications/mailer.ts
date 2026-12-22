import { Inject, Injectable } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';

import { ENTRADAS_CONFIG, type EntradasConfig } from '../config';

export interface MailAttachment {
  cid: string;
  content: Buffer;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments: MailAttachment[];
}

/**
 * Envoltorio delgado sobre nodemailer. No reintenta ni gestiona colas: eso
 * es responsabilidad de NotificationDispatcher.
 */
@Injectable()
export class Mailer {
  private readonly transporter: Transporter;

  constructor(@Inject(ENTRADAS_CONFIG) private readonly config: EntradasConfig) {
    this.transporter = createTransport(this.config.SMTP_URL);
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.config.MAIL_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: message.attachments,
    });
  }
}
