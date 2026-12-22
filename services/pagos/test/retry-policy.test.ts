import { CHARGE_MAX_ATTEMPTS, retryDelayMs } from '../src/charges/retry-policy';

describe('Política de reintentos', () => {
  const retryIndexes = [0, 1, 2] as const;

  it('permite un intento inicial y tres reintentos', () => {
    expect(CHARGE_MAX_ATTEMPTS).toBe(4);
  });

  it.each([
    { random: 0, expected: [800, 1600, 3200] },
    { random: 0.5, expected: [1000, 2000, 4000] },
    { random: 1, expected: [1200, 2400, 4800] },
  ])('calcula las esperas con random = $random', ({ random, expected }) => {
    expect(
      retryIndexes.map((index) => retryDelayMs(index, undefined, () => random)),
    ).toEqual(expected);
  });

  it('escala las tres esperas con una base de prueba', () => {
    expect(
      retryIndexes.map((index) => retryDelayMs(index, 10, () => 0.5)),
    ).toEqual([10, 20, 40]);
  });
});
