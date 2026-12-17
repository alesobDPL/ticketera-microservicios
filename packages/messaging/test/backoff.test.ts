import { reconnectDelaySeconds } from '../src/backoff';

it('aumenta la espera de reconexión desde 1 s hasta un máximo de 30 s', () => {
  expect(Array.from({ length: 9 }, (_, attempt) => reconnectDelaySeconds(attempt))).toEqual([
    1, 2, 4, 8, 16, 30, 30, 30, 30,
  ]);
});
