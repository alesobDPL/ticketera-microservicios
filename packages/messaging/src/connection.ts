import { connect, type AmqpConnectionManager } from 'amqp-connection-manager';
import type { Logger } from 'pino';
import { reconnectDelaySeconds } from './backoff';

export function createAmqpConnection({ url, logger }: {
  url: string;
  logger: Pick<Logger, 'info' | 'warn'>;
}): AmqpConnectionManager {
  let attempt = 0;
  const connection = connect(url, { reconnectTimeInSeconds: reconnectDelaySeconds(attempt) });

  function scheduleReconnect(err?: Error): void {
    const delaySeconds = reconnectDelaySeconds(attempt++);
    connection.reconnectTimeInSeconds = delaySeconds;
    logger.warn({ err, delaySeconds }, 'Conexión AMQP interrumpida');
  }

  connection.on('disconnect', ({ err }) => scheduleReconnect(err));
  connection.on('connectFailed', ({ err }) => scheduleReconnect(err));
  connection.on('connect', () => {
    attempt = 0;
    connection.reconnectTimeInSeconds = reconnectDelaySeconds(attempt);
    logger.info('Conexión AMQP establecida');
  });
  return connection;
}
