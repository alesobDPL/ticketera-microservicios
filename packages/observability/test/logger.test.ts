import { CORRELATION_HEADER, isCorrelationId } from '@ticketera/contracts';
import {
  createLoggerApp,
  expectRequestLogs,
  incomingId,
} from './logger.fixture';

// Cada modo usa su propio archivo por el estado estático de nestjs-pino.
let fixture: Awaited<ReturnType<typeof createLoggerApp>>;

beforeAll(async () => {
  fixture = await createLoggerApp('origin');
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

test.each(['/health/live', '/health/ready'])(
  'omite los logs de %s',
  async (path) => {
    const { client, logLines } = fixture;
    await client.get(path).expect(200);

    expect(logLines).toEqual([]);
  },
);
