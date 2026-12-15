import { CORRELATION_HEADER, isCorrelationId } from '../src';

const id = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

test('expone la cabecera y acepta un UUID canónico', () => {
  expect(CORRELATION_HEADER).toBe('x-correlation-id');
  expect(isCorrelationId(id)).toBe(true);
});

test.each(['abc', '', undefined, id + '\n', 'a'.repeat(300), [id]])(
  'rechaza un valor inválido (%#)',
  (value) => {
    expect(isCorrelationId(value)).toBe(false);
  },
);
