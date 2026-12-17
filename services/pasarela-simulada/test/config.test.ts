import { readConfig } from '../src/config';

describe('Configuración de la pasarela simulada', () => {
  it('usa el puerto 4010 y nivel info por defecto', () => {
    expect(readConfig({})).toEqual({ PORT: 4010, LOG_LEVEL: 'info' });
  });

  it('lee el puerto y el nivel de log del entorno', () => {
    expect(readConfig({ PORT: '4020', LOG_LEVEL: 'warn' })).toEqual({
      PORT: 4020,
      LOG_LEVEL: 'warn',
    });
  });

  it.each(['0', '65536', '1.5', 'abc'])('rechaza el puerto %s', (PORT) => {
    expect(() => readConfig({ PORT })).toThrow('PORT');
  });

  it('rechaza un nivel de log inválido', () => {
    expect(() => readConfig({ LOG_LEVEL: 'invalid' })).toThrow('LOG_LEVEL');
  });
});
