import { randomUUID } from 'node:crypto';
import { ReservationStatusSchema } from '@ticketera/contracts';
import { decidePay } from '../src/reservations/pay-rules';

const receivedKey = randomUUID();
const otherKey = randomUUID();

describe('Reglas de idempotencia del pago', () => {
  it.each([null, receivedKey, otherKey])(
    'inicia una retención vigente con clave guardada %s',
    (storedKey) => {
      expect(
        decidePay({ status: 'HELD', expired: false, storedKey, receivedKey }),
      ).toBe('start');
    },
  );

  it.each([null, receivedKey, otherKey])(
    'rechaza una retención vencida con clave guardada %s',
    (storedKey) => {
      expect(
        decidePay({ status: 'HELD', expired: true, storedKey, receivedKey }),
      ).toBe('expired');
    },
  );

  describe.each(
    ReservationStatusSchema.options.filter((status) => status !== 'HELD'),
  )('%s', (status) => {
    it.each([true, false])(
      'repite con la misma clave (vencida: %s)',
      (expired) => {
        expect(
          decidePay({ status, expired, storedKey: receivedKey, receivedKey }),
        ).toBe('same');
      },
    );

    it.each([true, false])(
      'rechaza otra clave o ninguna (vencida: %s)',
      (expired) => {
        for (const storedKey of [otherKey, null]) {
          expect(decidePay({ status, expired, storedKey, receivedKey })).toBe(
            'conflict',
          );
        }
      },
    );
  });
});
