import { Module } from '@nestjs/common';
import { Mailer } from './mailer';
import { NotificationDispatcher } from './notification.dispatcher';

/**
 * `EntradasDatabase` y `ENTRADAS_CONFIG` ya son globales (los provee
 * `AppModule.register()`), así que no hace falta redeclararlos aquí.
 */
@Module({
  providers: [Mailer, NotificationDispatcher],
})
export class NotificationsModule {}
