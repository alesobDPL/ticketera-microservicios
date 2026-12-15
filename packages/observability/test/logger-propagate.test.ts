import { CORRELATION_HEADER } from '@ticketera/contracts';
import {
  createLoggerApp,
  expectRequestLogs,
  incomingId,
} from './logger.fixture';

test('propagate conserva el UUID en la cabecera, el decorador y los logs', async () => {
  const { app, client, logLines } = await createLoggerApp('propagate');
  try {
    await app.init();
    const response = await client
      .get('/ping')
      .set(CORRELATION_HEADER, incomingId)
      .expect(200);

    expect(response.get(CORRELATION_HEADER)).toBe(incomingId);
    expect(response.body).toEqual({ correlationId: incomingId });
    expectRequestLogs(logLines, incomingId);
  } finally {
    await app.close();
  }
});
