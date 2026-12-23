import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CORRELATION_HEADER,
  INTERNAL_USER_EMAIL_HEADER,
  isCorrelationId,
} from '@ticketera/contracts';
import {
  createLoggerApp,
  expectRequestLogs,
  incomingId,
} from './logger.fixture';

// Cada modo usa su propio archivo por el estado estático de nestjs-pino.
let fixture: Awaited<ReturnType<typeof createLoggerApp>>;
const responseCookie = 'session=response-secret; HttpOnly';

beforeAll(async () => {
  fixture = await createLoggerApp('origin');
  fixture.app.use(
    '/ping',
    (_request: IncomingMessage, response: ServerResponse, next: () => void) => {
      response.setHeader('Set-Cookie', responseCookie);
      next();
    },
  );
  await fixture.app.init();
});

beforeEach(() => {
  fixture.logLines.length = 0;
});

afterAll(async () => {
  await fixture?.app.close();
});

test('origin usa el mismo UUID nuevo en la cabecera, el decorador y los logs', async () => {
  const { client, logLines } = fixture;
  const response = await client
    .get('/ping')
    .set(CORRELATION_HEADER, incomingId)
    .expect(200);
  const id = response.get(CORRELATION_HEADER);

  if (!isCorrelationId(id)) {
    throw new Error(
      'La respuesta debe traer un UUID en la cabecera de correlación',
    );
  }
  expect(id).not.toBe(incomingId);
  expect(response.body).toEqual({ correlationId: id });
  expectRequestLogs(logLines, id);
});

test('redacta las cabeceras sensibles de petición y respuesta', async () => {
  const { client, logLines } = fixture;
  const cookie = 'session=request-secret';
  const authorization = 'Bearer request-token';
  const userAgent = 'logger-test';
  const response = await client
    .get('/ping')
    .set('Cookie', cookie)
    .set('Authorization', authorization)
    .set('User-Agent', userAgent)
    .set(CORRELATION_HEADER, incomingId)
    .expect(200)
    .expect('Set-Cookie', responseCookie);

  expect(logLines.map((line) => JSON.parse(line) as unknown)).toContainEqual(
    expect.objectContaining({
      msg: 'request completed',
      req: expect.objectContaining({
        headers: expect.objectContaining({
          'user-agent': userAgent,
          [CORRELATION_HEADER]: incomingId,
        }),
      }),
      res: expect.objectContaining({
        headers: expect.objectContaining({
          [CORRELATION_HEADER]: response.get(CORRELATION_HEADER),
        }),
      }),
    }),
  );
  for (const value of [cookie, authorization, responseCookie]) {
    expect(logLines.join('')).not.toContain(value);
  }
});

test('no expone el correo del comprador (x-user-email) en texto plano en los logs', async () => {
  const { client, logLines } = fixture;
  const buyerEmail = 'compradora.secreta@example.com';
  await client
    .get('/ping')
    .set(INTERNAL_USER_EMAIL_HEADER, buyerEmail)
    .set(CORRELATION_HEADER, incomingId)
    .expect(200);

  expect(logLines.map((line) => JSON.parse(line) as unknown)).toContainEqual(
    expect.objectContaining({
      msg: 'request completed',
      req: expect.objectContaining({
        headers: expect.objectContaining({
          [INTERNAL_USER_EMAIL_HEADER]: '[Redacted]',
        }),
      }),
    }),
  );
  expect(logLines.join('')).not.toContain(buyerEmail);
});

test.each(['/health/live', '/health/ready'])(
  'omite los logs de %s',
  async (path) => {
    const { client, logLines } = fixture;
    await client.get(path).expect(200);

    expect(logLines).toEqual([]);
  },
);
