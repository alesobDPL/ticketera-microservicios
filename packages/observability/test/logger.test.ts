import 'reflect-metadata';
import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CORRELATION_HEADER, isCorrelationId } from '@ticketera/contracts';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import {
  CorrelationId,
  createLoggerParams,
  type CorrelationMode,
} from '../src';

const incomingId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

@Controller()
class ProbeController {
  constructor(private readonly logger: PinoLogger) {}

  @Get('ping')
  ping(@CorrelationId() correlationId: string) {
    this.logger.info('ping');
    return { correlationId };
  }

  @Get(['health/live', 'health/ready'])
  health() {
    return { status: 'up' };
  }
}

let app: INestApplication | undefined;
const logLines: string[] = [];

async function startApp(correlation: CorrelationMode) {
  const module = await Test.createTestingModule({
    imports: [
      LoggerModule.forRoot(
        createLoggerParams({
          service: 'gateway',
          correlation,
          level: 'info',
          destination: {
            write(line: string) {
              logLines.push(line);
            },
          },
        }),
      ),
    ],
    controllers: [ProbeController],
  }).compile();

  const application = module.createNestApplication({ logger: false });
  app = application;
  await application.init();
  return request(application.getHttpServer());
}

function expectRequestLogs(correlationId: string) {
  expect(logLines.length).toBeGreaterThanOrEqual(2);
  const logs = logLines.map((line) => JSON.parse(line) as unknown);
  expect(logs).toContainEqual(expect.objectContaining({ msg: 'ping' }));

  for (const log of logs) {
    expect(log).toEqual(
      expect.objectContaining({
        service: 'gateway',
        instanceId: expect.stringMatching(/\S/),
        correlationId,
        level: 'info',
        msg: expect.any(String),
      }),
    );
  }
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  logLines.length = 0;
});

test('origin usa el mismo UUID nuevo en la cabecera, el decorador y los logs', async () => {
  const client = await startApp('origin');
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
  expectRequestLogs(id);
});

test('propagate conserva el UUID en la cabecera, el decorador y los logs', async () => {
  const client = await startApp('propagate');
  const response = await client
    .get('/ping')
    .set(CORRELATION_HEADER, incomingId)
    .expect(200);

  expect(response.get(CORRELATION_HEADER)).toBe(incomingId);
  expect(response.body).toEqual({ correlationId: incomingId });
  expectRequestLogs(incomingId);
});

test.each(['/health/live', '/health/ready'])(
  'omite los logs de %s',
  async (path) => {
    const client = await startApp('origin');
    await client.get(path).expect(200);

    expect(logLines).toEqual([]);
  },
);
