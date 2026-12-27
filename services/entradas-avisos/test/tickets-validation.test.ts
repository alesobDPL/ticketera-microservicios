import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { INTERNAL_USER_EMAIL_HEADER } from '@ticketera/contracts';
import { createLoggerParams } from '@ticketera/observability';
import { LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { ENTRADAS_CONFIG, readConfig } from '../src/config';
import { EmailPreviewController } from '../src/tickets/email-preview.controller';
import { signTicket } from '../src/tickets/ticket-code';
import { TicketsController } from '../src/tickets/tickets.controller';
import { TicketsRepository } from '../src/tickets/tickets.repository';

// Prueba sin Testcontainers (encargo E60): monta solo los dos controladores de
// `tickets` con un repositorio simulado, para poder correr con `pnpm --filter
// entradas-avisos test` (que excluye los `*.int.test.ts`, que sí usan Postgres real).

const TICKET_HMAC_SECRET = 'x'.repeat(32);
const ownerEmail = 'duena@demo.local';

const config = readConfig({
  DATABASE_URL: 'postgresql://entradas:example@localhost/entradas_db',
  RABBITMQ_URL: 'amqp://localhost:5672',
  SMTP_URL: 'smtp://localhost:1025',
  TICKET_HMAC_SECRET,
  LOG_LEVEL: 'debug',
});

function createMockRepo() {
  return {
    listByOwner: jest.fn(),
    findByIdAndOwner: jest.fn(),
    markUsed: jest.fn(),
    findNotificationForOwner: jest.fn(),
  };
}

async function buildApp(mockRepo: ReturnType<typeof createMockRepo>, logLines: string[]) {
  const module = await Test.createTestingModule({
    controllers: [TicketsController, EmailPreviewController],
    imports: [
      LoggerModule.forRoot(
        createLoggerParams({
          service: 'entradas-avisos',
          correlation: 'propagate',
          level: 'debug',
          debugPaths: [/^\/tickets$/, /^\/reservations\/[^/]+\/email$/],
          destination: {
            write(line: string) {
              logLines.push(line);
            },
          },
        }),
      ),
    ],
    providers: [
      { provide: TicketsRepository, useValue: mockRepo },
      { provide: ENTRADAS_CONFIG, useValue: config },
    ],
  }).compile();

  const app: INestApplication = module.createNestApplication({ logger: false });
  await app.init();
  return app;
}

describe('Validación de id y debugPaths en entradas-avisos (CA3/CA4/CA6)', () => {
  // Un solo `app`/`LoggerModule.forRoot(...)` para todo el archivo: nestjs-pino guarda el
  // middleware de pino-http en una variable de módulo que solo se construye una vez por
  // proceso, así que una segunda llamada a `forRoot` en el mismo archivo de Jest seguiría
  // escribiendo en el `destination` de la primera. Por eso cada modo/caso de logging vive
  // en su propio archivo (ver comentario en logger.test.ts) y aquí se reutiliza una sola app.
  let app: INestApplication;
  let mockRepo: ReturnType<typeof createMockRepo>;
  let logLines: string[];

  beforeAll(async () => {
    mockRepo = createMockRepo();
    logLines = [];
    app = await buildApp(mockRepo, logLines);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mockRepo.listByOwner.mockReset();
    mockRepo.findByIdAndOwner.mockReset();
    mockRepo.markUsed.mockReset();
    mockRepo.findNotificationForOwner.mockReset();
    logLines.length = 0;
  });

  it('GET /tickets/:id con un id sin forma de UUID da 400 invalid_request, no 500 (CA3)', async () => {
    const response = await request(app.getHttpServer())
      .get('/tickets/no-es-un-uuid')
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(400);

    expect(response.body.error.code).toBe('invalid_request');
    expect(mockRepo.findByIdAndOwner).not.toHaveBeenCalled();
  });

  it('POST /tickets/:id/verify con un id sin forma de UUID da 400 invalid_request, no 500 (CA3)', async () => {
    const response = await request(app.getHttpServer())
      .post('/tickets/no-es-un-uuid/verify')
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload: 'cualquier-cosa' })
      .expect(400);

    expect(response.body.error.code).toBe('invalid_request');
    expect(mockRepo.findByIdAndOwner).not.toHaveBeenCalled();
  });

  it('POST /tickets/:id/verify responde demo_expired si la demo vence en medio (N6)', async () => {
    const id = randomUUID();
    const row = { id, used_at: null, demo_expired: false };
    mockRepo.findByIdAndOwner
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce({ ...row, demo_expired: true });
    mockRepo.markUsed.mockResolvedValue(undefined);

    const response = await request(app.getHttpServer())
      .post(`/tickets/${id}/verify`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .send({ qrPayload: signTicket(TICKET_HMAC_SECRET, id).qrPayload })
      .expect(200);

    expect(response.body).toEqual({ result: 'demo_expired', usedAt: null });
  });

  it('GET /reservations/:id/email con un id sin forma de UUID da 400 invalid_request, no 500 (CA4)', async () => {
    const response = await request(app.getHttpServer())
      .get('/reservations/no-es-un-uuid/email')
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(400);

    expect(response.body.error.code).toBe('invalid_request');
    expect(mockRepo.findNotificationForOwner).not.toHaveBeenCalled();
  });

  it('GET /tickets con 200 se registra en nivel debug, no info (CA6/N5)', async () => {
    mockRepo.listByOwner.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/tickets')
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(200);

    const completionLog = logLines
      .map((line) => JSON.parse(line) as { msg?: string; level?: string })
      .find((log) => log.msg === 'request completed');
    expect(completionLog).toBeDefined();
    expect(completionLog?.level).toBe('debug');
  });

  it('GET /reservations/:id/email con 200 se registra en nivel debug, no info (CA6/N5)', async () => {
    const reservationId = randomUUID();
    mockRepo.findNotificationForOwner.mockResolvedValue({
      id: randomUUID(),
      reservation_id: reservationId,
      recipient: ownerEmail,
      subject: 'Tus entradas',
      body_text: 'Asiento F7',
      body_html: '<p>Asiento F7</p>',
      status: 'PENDING',
      attempts: 0,
      last_error: null,
      created_at: new Date('2028-01-01T00:00:00Z'),
      sent_at: null,
    });

    await request(app.getHttpServer())
      .get(`/reservations/${reservationId}/email`)
      .set(INTERNAL_USER_EMAIL_HEADER, ownerEmail)
      .expect(200);

    const completionLog = logLines
      .map((line) => JSON.parse(line) as { msg?: string; level?: string })
      .find((log) => log.msg === 'request completed');
    expect(completionLog).toBeDefined();
    expect(completionLog?.level).toBe('debug');
  });
});
