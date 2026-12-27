import { randomUUID } from 'node:crypto';
import {
  MESSAGE_TYPES,
  type DemoFault,
  type F3Message,
} from '@ticketera/contracts';
import { ChargeExecutor } from '../src/charges/charge.executor';
import type {
  Charge,
  ChargesRepository,
} from '../src/charges/charges.repository';
import { CircuitBreaker } from '../src/charges/circuit-breaker';
import type { CircuitLane, CircuitLanes } from '../src/charges/circuit-lanes';
import type { ChargeClassification } from '../src/charges/classify';
import type { PasarelaClient } from '../src/charges/pasarela.client';

function setup() {
  const correlationId = randomUUID();
  const command: F3Message<'payments.charge'> = {
    type: MESSAGE_TYPES.PAYMENTS_CHARGE,
    correlationId,
    causationId: correlationId,
    messageId: randomUUID(),
    occurredAt: new Date().toISOString(),
    payload: {
      reservationId: randomUUID(),
      userId: randomUUID(),
      amount: 1500,
      demoFault: 'none',
    },
  };
  const charge = {
    id: randomUUID(),
    reservation_id: command.payload.reservationId,
    void_requested_at: null,
  } as Charge;
  const charges = {
    recordAttempt: jest.fn(),
    requestVoid: jest.fn(),
    findByReservation: jest.fn(),
  };
  const pasarela = { charge: jest.fn(), void: jest.fn() };
  const logger = { info: jest.fn(), warn: jest.fn() };
  const breakers: CircuitLanes = {
    normal: new CircuitBreaker({ logger, failureThreshold: 1 }),
    demo: new CircuitBreaker({ logger, failureThreshold: 1 }),
  };
  const executor = new ChargeExecutor(
    charges as unknown as ChargesRepository,
    pasarela as unknown as PasarelaClient,
    breakers,
    logger,
    1,
  );
  return { executor, charge, command, charges, pasarela, breakers };
}

it.each<ChargeClassification>([
  { kind: 'approved', providerChargeId: 'prov-1' },
  { kind: 'declined', lastError: 'http_400' },
  { kind: 'uncertain', lastError: 'timeout' },
])(
  'notifica al circuito antes de registrar un intento $kind',
  async (classification) => {
    const { executor, charge, command, charges, pasarela, breakers } = setup();
    const breaker = breakers.normal;
    const dbError = new Error('Falló la escritura del intento');
    const success = jest.spyOn(breaker, 'recordSuccess');
    const failure = jest.spyOn(breaker, 'recordFailure');
    pasarela.charge.mockResolvedValue(classification);
    charges.recordAttempt.mockRejectedValue(dbError);

    await expect(executor.execute(charge, command)).rejects.toBe(dbError);

    const notification =
      classification.kind === 'uncertain' ? failure : success;
    expect(notification).toHaveBeenCalledTimes(1);
    expect(notification.mock.invocationCallOrder[0]).toBeLessThan(
      charges.recordAttempt.mock.invocationCallOrder[0],
    );
  },
);

it.each<[DemoFault, CircuitLane, CircuitLane]>([
  ['none', 'normal', 'demo'],
  ['slow', 'demo', 'normal'],
  ['fail', 'demo', 'normal'],
])(
  'con demoFault %s usa el circuito %s aunque el %s esté abierto',
  async (demoFault, own, other) => {
    const { executor, charge, command, pasarela, breakers } = setup();
    command.payload.demoFault = demoFault;
    breakers[other].recordFailure();
    pasarela.charge.mockResolvedValue({
      kind: 'failed',
      lastError: 'http_503',
    });

    await expect(executor.execute(charge, command)).resolves.toEqual({
      kind: 'final',
      result: { status: 'rejected', reason: 'circuit_open' },
    });
    // El primer intento llegó a la pasarela y abrió el circuito de su vía.
    expect(pasarela.charge).toHaveBeenCalledTimes(1);
    expect(breakers[own].state()).toBe('open');
  },
);

it('devuelve la aprobación ya guardada sin anularla cuando el cobro dejó de estar pendiente', async () => {
  const { executor, charge, command, charges, pasarela } = setup();
  charges.requestVoid.mockResolvedValue(false);
  charges.findByReservation.mockResolvedValue({
    ...charge,
    status: 'APPROVED',
    provider_charge_id: 'prov-1',
  });
  pasarela.void.mockResolvedValue({ statusCode: 409, body: undefined });

  await expect(
    executor.voidAndReject(charge, 'timeout', command.correlationId),
  ).resolves.toMatchObject({
    kind: 'final',
    result: { status: 'approved', providerChargeId: 'prov-1' },
  });
  expect(charges.findByReservation).toHaveBeenCalledWith(charge.reservation_id);
  expect(pasarela.void).not.toHaveBeenCalled();
});
