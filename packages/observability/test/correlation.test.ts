import { isCorrelationId } from '@ticketera/contracts';
import { resolveCorrelationId } from '../src';

const incomingId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

test('origin genera un UUID distinto del recibido', () => {
  const id = resolveCorrelationId(incomingId, 'origin');
  expect(isCorrelationId(id)).toBe(true);
  expect(id).not.toBe(incomingId);
});

test('propagate conserva un UUID válido', () => {
  expect(resolveCorrelationId(incomingId, 'propagate')).toBe(incomingId);
});

test('propagate usa solo el primer valor de un arreglo', () => {
  expect(resolveCorrelationId([incomingId, 'abc'], 'propagate')).toBe(
    incomingId,
  );
  expect(resolveCorrelationId(['abc', incomingId], 'propagate')).not.toBe(
    incomingId,
  );
});

test.each(['abc\nlevel=error', 'a'.repeat(300), undefined])(
  'propagate sustituye un encabezado inválido o ausente (%#)',
  (incoming) => {
    const id = resolveCorrelationId(incoming, 'propagate');
    expect(isCorrelationId(id)).toBe(true);
    expect(id).not.toBe(incoming);
  },
);
