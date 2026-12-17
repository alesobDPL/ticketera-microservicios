import { createServer } from 'node:http';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { createLoggerParams } from '../src';

test.each([
  ['/events/x/seats', 200, 'debug'],
  ['/events/x/seats?poll=true', 200, 'debug'],
  ['/events', 200, 'info'],
  ['/events', 404, 'warn'],
  ['/reservations/active', 404, 'debug'],
  ['/events/x/seats', 429, 'warn'],
  ['/events/x/seats', 503, 'error'],
])('registra %s con estado %i en %s', async (path, status, level) => {
  const logLines: string[] = [];
  const { pinoHttp: params } = createLoggerParams({
    service: 'gateway',
    correlation: 'origin',
    level: 'debug',
    debugPaths: [/^\/events\/[^/]+\/seats$/, /^\/reservations\/active$/],
    destination: {
      write(line: string) {
        logLines.push(line);
      },
    },
  });
  if (!Array.isArray(params)) {
    throw new Error('Se esperaba la configuración de pino-http con destino');
  }
  const logger = pinoHttp(...params);
  const server = createServer((req, res) => {
    logger(req, res);
    res.statusCode = status;
    res.end();
  });

  await request(server).get(path).expect(status);

  expect(logLines.map((line) => JSON.parse(line) as unknown)).toEqual([
    expect.objectContaining({
      level,
      res: expect.objectContaining({ statusCode: status }),
    }),
  ]);
});
