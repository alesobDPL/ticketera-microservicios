import { getPaymentKey } from './payment-key';

beforeEach(() => sessionStorage.clear());

it('conserva una clave única por reserva en sessionStorage', () => {
  const randomUUID = jest.spyOn(crypto, 'randomUUID');
  try {
    const key = getPaymentKey('reserva-1');
    expect(sessionStorage.getItem('ticketera:pay-key:reserva-1')).toBe(key);
    expect(getPaymentKey('reserva-1')).toBe(key);
    expect(getPaymentKey('reserva-2')).not.toBe(key);
    expect(randomUUID).toHaveBeenCalledTimes(2);
  } finally {
    randomUUID.mockRestore();
  }
});

it('recupera la clave después de una recarga simulada', () => {
  const key = getPaymentKey('reserva-1');
  jest.isolateModules(() => {
    const reloaded = jest.requireActual<typeof import('./payment-key')>('./payment-key');
    expect(reloaded.getPaymentKey('reserva-1')).toBe(key);
  });
});
