import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from 'pino';
import { enableProcessMetrics, type ServiceMetrics } from './metrics';

/** Puerto aparte del de la API: `/metrics` no pasa por `gateway` ni por `web`. */
export async function startMetricsServer(options: {
  metrics: ServiceMetrics;
  port: number;
  logger: Pick<Logger, 'warn'>;
}): Promise<{ port: number; close(): Promise<void> }> {
  const { metrics, port, logger } = options;
  const server = createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];
    if (request.method !== 'GET' || path !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    metrics
      .render()
      .then(({ contentType, body }) => {
        response.writeHead(200, { 'content-type': contentType }).end(body);
      })
      .catch((err: unknown) => {
        logger.warn({ err }, 'No se pudieron entregar las métricas');
        response.writeHead(500).end();
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (err) => {
    logger.warn({ err }, 'Falló el servidor de métricas');
  });
  server.unref();
  enableProcessMetrics(metrics);

  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
