import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { MESSAGE_TYPES } from '@ticketera/contracts';
import { buildEnvelope } from '@ticketera/messaging';
import type { Transaction } from 'kysely';
import type { PinoLogger } from 'nestjs-pino';
import type { EntradasConfig } from '../src/config';
import type { Database } from '../src/db/database';
import { ConfirmedHandler, type ConfirmedEnvelope } from '../src/messaging/confirmed.handler';

// Prueba unitaria sin Testcontainers (encargo E60, CA7): instancia `ConfirmedHandler`
// directamente, fuera del DI de Nest, con una `trx` simulada, para poder correr con
// `pnpm --filter entradas-avisos test` (que excluye `consumer.int.test.ts`).

const TICKET_HMAC_SECRET = 'x'.repeat(32);

function confirmedEnvelope(reservationId: string, seatCount: number): ConfirmedEnvelope {
  return buildEnvelope({
    type: MESSAGE_TYPES.RESERVATION_CONFIRMED,
    correlationId: randomUUID(),
    payload: {
      reservationId,
      buyer: { name: 'Compradora Demo', email: 'compradora@demo.local' },
      event: {
        id: randomUUID(),
        name: 'Gala de Verano',
        startsAt: '2028-01-22T23:00:00.000Z',
      },
      seats: Array.from({ length: seatCount }, (_, index) => ({
        seatId: `seat-${index}`,
        label: `F${index + 1}`,
      })),
      totalClp: 10_000 * seatCount,
      confirmedAt: new Date().toISOString(),
    },
  }) as ConfirmedEnvelope;
}

function createTrxMock() {
  const onConflictBuilder: {
    columns: jest.Mock;
    column: jest.Mock;
    doNothing: jest.Mock;
  } = {
    columns: jest.fn(() => onConflictBuilder),
    column: jest.fn(() => onConflictBuilder),
    doNothing: jest.fn(() => onConflictBuilder),
  };
  const queryBuilder: {
    insertInto: jest.Mock;
    values: jest.Mock;
    onConflict: jest.Mock;
    execute: jest.Mock;
  } = {
    insertInto: jest.fn(() => queryBuilder),
    values: jest.fn(() => queryBuilder),
    onConflict: jest.fn(() => queryBuilder),
    execute: jest.fn(() => Promise.resolve()),
  };
  return queryBuilder as unknown as Transaction<Database>;
}

describe('ConfirmedHandler registra ticketCount en "Entradas emitidas" (CA7/N15)', () => {
  it('incluye ticketCount igual a la cantidad de asientos emitidos', async () => {
    const config = { TICKET_HMAC_SECRET } as EntradasConfig;
    const infoMock = jest.fn();
    const logger = { info: infoMock } as unknown as PinoLogger;
    const handler = new ConfirmedHandler(config, logger);
    const trx = createTrxMock();
    const reservationId = randomUUID();
    const envelope = confirmedEnvelope(reservationId, 3);

    await handler.handle(trx, envelope);

    expect(infoMock).toHaveBeenCalledTimes(1);
    const [context, message] = infoMock.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toBe('Entradas emitidas');
    expect(context).toMatchObject({
      reservationId,
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
      ticketCount: 3,
    });
  });

  it('ticketCount vale 1 cuando se emite una sola entrada', async () => {
    const config = { TICKET_HMAC_SECRET } as EntradasConfig;
    const infoMock = jest.fn();
    const logger = { info: infoMock } as unknown as PinoLogger;
    const handler = new ConfirmedHandler(config, logger);
    const trx = createTrxMock();
    const envelope = confirmedEnvelope(randomUUID(), 1);

    await handler.handle(trx, envelope);

    const [context] = infoMock.mock.calls[0] as [Record<string, unknown>];
    expect(context.ticketCount).toBe(1);
  });
});
