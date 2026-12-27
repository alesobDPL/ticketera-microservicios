import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import { SESSION_COOKIE, type Ticket } from '@ticketera/contracts';
import request from 'supertest';
import { UsersRepository } from '../src/auth/users.repository';
import { readConfig } from '../src/config';
import { DemoFaultReader } from '../src/demo/demo-fault.reader';
import { PostgresIndicator } from '../src/health/postgres.indicator';
import { RedisIndicator } from '../src/health/redis.indicator';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

// Captura los logs reales de pino-http (encargo E60, CA5): comprueba que el tráfico
// normal de `GET /reservations/:id/email` se registra en nivel debug, no en info/warn,
// gracias a la nueva entrada de `debugPaths` en app.module.ts.
const mockLogLines: string[] = [];
jest.mock('@ticketera/observability', () => {
  const observability = jest.requireActual<
    typeof import('@ticketera/observability')
  >('@ticketera/observability');
  return {
    ...observability,
    createLoggerParams(
      options: Parameters<typeof observability.createLoggerParams>[0],
    ) {
      return observability.createLoggerParams({
        ...options,
        destination: { write: (line: string) => mockLogLines.push(line) },
      });
    },
  };
});

const buyer = {
  id: randomUUID(),
  name: 'Invitada Demo',
  type: 'guest' as const,
  email: 'invitada@demo.local',
};
const reservationId = randomUUID();
const ticketId = randomUUID();
const ticket: Ticket = {
  id: ticketId,
  reservationId,
  event: {
    id: randomUUID(),
    name: 'Concierto',
    startsAt: '2028-01-01T20:00:00-03:00',
  },
  seat: { seatId: 'A1', label: 'A1' },
  code: `TK-${ticketId.slice(0, 8).toUpperCase()}`,
  qrPayload: `TKT1.${ticketId}.${'A'.repeat(43)}`,
  qrImage: 'data:image/png;base64,AAAA',
  issuedAt: '2028-01-01T19:00:00-03:00',
  usedAt: null,
  demoExpired: false,
};
const email = {
  reservationId,
  to: buyer.email,
  subject: 'Tus entradas',
  text: 'Te enviamos tus entradas.',
  status: 'PENDING',
  sentAt: null,
};
const secret = 'clave-exclusiva-de-pruebas-de-debug-paths';
const token = new JwtService({ secret }).sign(
  { sub: buyer.id, type: buyer.type },
  { expiresIn: 3600 },
);
const cookie = `${SESSION_COOKIE}=${token}`;

describe('debugPaths del gateway (CA5/N5)', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;

  async function startGateway(body: unknown) {
    upstream = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(body));
    });
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app = await createApp(
      readConfig({
        DATABASE_URL: 'postgres://gateway:demo@127.0.0.1:5432/gateway_db',
        REDIS_URL: 'redis://127.0.0.1:6379',
        JWT_SECRET: secret,
        EVENTOS_URL: url,
        RESERVAS_URL: url,
        ENTRADAS_AVISOS_URL: url,
        LOG_LEVEL: 'debug',
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    jest.spyOn(app.get(UsersRepository), 'findById').mockResolvedValue(buyer);
    await app.init();
    return request(app.getHttpServer());
  }

  beforeEach(() => {
    mockLogLines.length = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (!upstream) return;
    const server = upstream;
    upstream = undefined;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });

  it('GET /reservations/:id/email con 200 se registra en nivel debug, no info ni warn (CA5)', async () => {
    const gateway = await startGateway({ email });

    await gateway
      .get(`/reservations/${reservationId}/email`)
      .set('Cookie', cookie)
      .expect(200);

    const logs = mockLogLines.map(
      (line) => JSON.parse(line) as { msg?: string; level?: string },
    );
    const completionLog = logs.find((log) => log.msg === 'request completed');
    expect(completionLog).toBeDefined();
    expect(completionLog?.level).toBe('debug');
    expect(logs.some((log) => log.level === 'info' || log.level === 'warn')).toBe(
      false,
    );
  });

  it('GET /tickets con 200 se registra en nivel debug, no info ni warn (ya cubierto, control de no-regresión)', async () => {
    const gateway = await startGateway({ tickets: [ticket] });

    await gateway.get('/tickets').set('Cookie', cookie).expect(200);

    const logs = mockLogLines.map(
      (line) => JSON.parse(line) as { msg?: string; level?: string },
    );
    const completionLog = logs.find((log) => log.msg === 'request completed');
    expect(completionLog).toBeDefined();
    expect(completionLog?.level).toBe('debug');
  });

  it('GET /demo/stream con 200 se registra en nivel debug', async () => {
    await startGateway({});
    // Aquí no hay Redis ni PostgreSQL: se simulan sus lecturas.
    jest
      .spyOn(app!.get(DemoFaultReader), 'state')
      .mockResolvedValue({ mode: 'none', secondsLeft: 0 });
    jest
      .spyOn(app!.get(PostgresIndicator), 'check')
      .mockResolvedValue({ postgres: { status: 'up' } });
    jest
      .spyOn(app!.get(RedisIndicator), 'check')
      .mockResolvedValue({ redis: { status: 'up' } });
    await app!.listen(0, '127.0.0.1');
    mockLogLines.length = 0;

    const client = new AbortController();
    const response = await fetch(`${await app!.getUrl()}/demo/stream`, {
      headers: { Cookie: cookie },
      signal: client.signal,
    });
    expect(response.status).toBe(200);
    await response.body!.getReader().read();
    client.abort();

    const completed = () =>
      mockLogLines
        .map(
          (line) =>
            JSON.parse(line) as {
              msg?: string;
              level?: string;
              req?: { url?: string };
            },
        )
        .find((log) => log.req?.url === '/demo/stream');
    const deadline = Date.now() + 5_000;
    while (!completed() && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(completed()?.level).toBe('debug');
  });
});
