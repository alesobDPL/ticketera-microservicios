import { computeTotal } from '../src/reservations/reservations.service';

describe('Total de una retención', () => {
  it('multiplica el precio por la cantidad de asientos', () => {
    expect(computeTotal(18000, 3)).toBe(54000);
  });

  it('rechaza una retención sin asientos', () => {
    expect(() => computeTotal(25000, 0)).toThrow();
  });
});
