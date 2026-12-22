import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { JwtService } from '@nestjs/jwt';
import {
  CORRELATION_HEADER,
  ERROR_CODES,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_HEADER,
  SESSION_COOKIE,
  isCorrelationId,
  type Ticket,
} from '@ticketera/contracts';
import request from 'supertest';
import { UsersRepository } from '../src/auth/users.repository';
import { readConfig } from '../src/config';
import { createApp } from '../src/main';
import { RateLimiter } from '../src/rate-limit/rate-limiter';

const buyer = {
  id: randomUUID(),
  name: 'Invitado Demo',
  type: 'guest' as const,
  email: 'guest@demo.local',
};
const ticketId = randomUUID();
const reservationId = randomUUID();
const verifyBody = { qrPayload: `TKT1.${ticketId}.${'A'.repeat(43)}` };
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
  qrPayload: verifyBody.qrPayload,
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
const secret = 'clave-exclusiva-de-pruebas-de-entradas';
const token = new JwtService({ secret }).sign(
  { sub: buyer.id, type: buyer.type },
  { expiresIn: 3600 },
);
const cookie = `${SESSION_COOKIE}=${token}`;

const routes = [
  ['get', '/tickets', { tickets: [ticket] }],
  ['get', `/tickets?reservationId=${reservationId}`, { tickets: [ticket] }],
  ['get', `/tickets/${ticketId}`, { ticket }],
  [
    'post',
    `/tickets/${ticketId}/verify`,
    { result: 'valid', usedAt: ticket.issuedAt },
  ],
  ['get', `/reservations/${reservationId}/email`, { email }],
] as const;

function apiError(code: keyof typeof ERROR_CODES) {
  return { error: { code, message: ERROR_CODES[code].message } };
}

describe('proxy de entradas', () => {
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let upstream: ReturnType<typeof createServer> | undefined;
  let headers: IncomingHttpHeaders | undefined;
  let forwardedBody: unknown;
  let forwardedCalls: Array<{
    method: string | undefined;
    url: string | undefined;
  }>;

  async function startGateway(
    status: number | 'network' = 200,
    body: unknown = { tickets: [ticket] },
    delayMs = 0,
  ) {
    forwardedCalls = [];
    headers = undefined;
    forwardedBody = undefined;
    upstream = createServer((req, res) => {
      headers = req.headers;
      forwardedCalls.push({ method: req.method, url: req.url });
      let input = '';
      req.setEncoding('utf8').on('data', (chunk: string) => {
        input += chunk;
      });
      req.on('end', () => {
        forwardedBody = input ? (JSON.parse(input) as unknown) : undefined;
        if (status === 'network') return req.socket.destroy();
        res.setHeader('Content-Type', 'application/json');
        if (delayMs === 0)
          return res.writeHead(status).end(JSON.stringify(body));
        const timer = setTimeout(
          () => res.writeHead(status).end(JSON.stringify(body)),
          delayMs,
        );
        res.once('close', () => clearTimeout(timer));
      });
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
        LOG_LEVEL: 'silent',
      }),
    );
    jest.spyOn(app.get(RateLimiter), 'retryAfter').mockResolvedValue(undefined);
    jest.spyOn(app.get(UsersRepository), 'findById').mockResolvedValue(buyer);
    await app.init();
    return request(app.getHttpServer());
  }

  afterEach(async () => {
    await app?.close();
    if (!upstream) return;
    const server = upstream;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  });

  it.each(routes)('exige sesión en %s %s', async (method, path) => {
    const gateway = await startGateway();
    const call = gateway[method](path);
    if (method === 'post') call.send(verifyBody);
    await call.expect(401, apiError('unauthorized'));
    expect(forwardedCalls).toEqual([]);
  });

  it.each(routes)(
    'propaga %s %s con las cabeceras generadas por gateway',
    async (method, path, body) => {
      const gateway = await startGateway(200, body);
      const clientCorrelationId = randomUUID();
      const call = gateway[method](path)
        .set('Cookie', cookie)
        .set(INTERNAL_USER_HEADER, randomUUID())
        .set(INTERNAL_USER_EMAIL_HEADER, 'otro@demo.local')
        .set(CORRELATION_HEADER, clientCorrelationId)
        .set('X-Forwarded-For', '192.0.2.5')
        .set('Authorization', 'Bearer token-ajeno');
      if (method === 'post')
        call.send({ ...verifyBody, userEmail: 'otro@demo.local' });
      const response = await call.expect(200, body);
      expect(forwardedCalls).toEqual([
        { method: method.toUpperCase(), url: path },
      ]);
      expect(forwardedBody).toEqual(method === 'post' ? verifyBody : undefined);
      expect(headers?.[INTERNAL_USER_HEADER]).toBe(buyer.id);
      expect(headers?.[INTERNAL_USER_EMAIL_HEADER]).toBe(buyer.email);
      expect(headers?.[CORRELATION_HEADER]).toBe(
        response.get(CORRELATION_HEADER),
      );
      expect(isCorrelationId(headers?.[CORRELATION_HEADER])).toBe(true);
      expect(headers?.[CORRELATION_HEADER]).not.toBe(clientCorrelationId);
      expect(headers).not.toHaveProperty('x-forwarded-for');
      expect(headers).not.toHaveProperty('cookie');
      expect(headers).not.toHaveProperty('authorization');
    },
  );

  it.each([
    ['get', '/tickets/no-uuid'],
    ['get', '/tickets?reservationId=no-uuid'],
    ['post', '/tickets/no-uuid/verify'],
    ['get', '/reservations/no-uuid/email'],
  ] as const)('valida el UUID en %s %s', async (method, path) => {
    const gateway = await startGateway();
    const call = gateway[method](path).set('Cookie', cookie);
    if (method === 'post') call.send(verifyBody);
    await call.expect(400, apiError('invalid_request'));
    expect(forwardedCalls).toEqual([]);
  });

  it('valida el cuerpo de verify antes de llamar al servicio', async () => {
    const gateway = await startGateway();
    await gateway
      .post(`/tickets/${ticketId}/verify`)
      .set('Cookie', cookie)
      .send({ qrPayload: 'A'.repeat(201) })
      .expect(400, apiError('invalid_request'));
    expect(forwardedCalls).toEqual([]);
  });

  it('rechaza una sesión cuyo usuario ya no existe', async () => {
    const gateway = await startGateway();
    jest
      .spyOn(app!.get(UsersRepository), 'findById')
      .mockResolvedValue(undefined);
    await gateway
      .get('/tickets')
      .set('Cookie', cookie)
      .expect(401, apiError('unauthorized'));
    expect(forwardedCalls).toEqual([]);
  });

  it.each([
    ['get', `/tickets/${ticketId}`, 'ticket_not_found'],
    ['post', `/tickets/${ticketId}/verify`, 'ticket_not_found'],
    ['get', `/reservations/${reservationId}/email`, 'reservation_not_found'],
  ] as const)('traduce el 404 de %s %s', async (method, path, code) => {
    const gateway = await startGateway(404, apiError(code));
    const call = gateway[method](path).set('Cookie', cookie);
    if (method === 'post') call.send(verifyBody);
    await call.expect(404, apiError(code));
  });

  it('responde 503 si entradas-avisos supera el timeout', async () => {
    const gateway = await startGateway(200, { tickets: [ticket] }, 3500);
    await gateway
      .get('/tickets')
      .set('Cookie', cookie)
      .timeout({ deadline: 3300 })
      .expect(503, apiError('tickets_unavailable'));
  });

  it.each(routes)(
    'rechaza el contrato inválido de %s %s',
    async (method, path) => {
      const gateway = await startGateway(200, { internal: 'detalle privado' });
      const call = gateway[method](path).set('Cookie', cookie);
      if (method === 'post') call.send(verifyBody);
      await call.expect(503, apiError('tickets_unavailable'));
    },
  );

  it.each([500, 'network'] as const)(
    'responde 503 ante el fallo %s',
    async (status) => {
      const gateway = await startGateway(status, {
        internal: 'detalle privado',
      });
      await gateway
        .get('/tickets')
        .set('Cookie', cookie)
        .expect(503, apiError('tickets_unavailable'));
    },
  );
});
