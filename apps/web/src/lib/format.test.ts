import { formatClp, formatEventDate } from './format';

const galaDate = '2028-01-22T20:00:00-03:00';

describe('formato chileno', () => {
  it('formatea el precio final en pesos chilenos', () => {
    expect(formatClp(18000)).toBe('$18.000');
  });

  it('formatea la fecha y la hora de la gala', () => {
    expect(formatEventDate(galaDate)).toBe('Sáb 22 ene · 20:00');
  });

  it('mantiene la hora de Santiago con el entorno en UTC', () => {
    const previousTimezone = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      expect(formatEventDate(galaDate)).toBe('Sáb 22 ene · 20:00');
    } finally {
      if (previousTimezone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = previousTimezone;
      }
    }
  });

  it('conserva los minutos y el día local cuando en UTC ya es lunes', () => {
    expect(formatEventDate('2028-02-13T20:30:00-03:00')).toBe('Dom 13 feb · 20:30');
    expect(formatEventDate('2028-02-14T02:30:00Z')).toBe('Dom 13 feb · 23:30');
  });
});
