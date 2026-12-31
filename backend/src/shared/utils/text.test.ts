import { describe, expect, it } from 'vitest';
import { csvCell, normalizeDni, normalizeText, whatsappNumber } from './text';

describe('texto', () => {
  it('normaliza acentos y signos', () => {
    expect(normalizeText('  TRANSF. de  José PÉREZ/Núñez ')).toBe('transf de jose perez nunez');
  });
  it('limpia el DNI y descarta notas', () => {
    expect(normalizeDni('30.111.222')).toBe('30111222');
    expect(normalizeDni('no tiene')).toBeNull();
    expect(normalizeDni('123')).toBeNull();
    // Extranjeros: DNI de la serie 9x millones y pasaportes con letras.
    expect(normalizeDni(' 95.123.456 ')).toBe('95123456');
    expect(normalizeDni('aab 123456')).toBe('AAB123456');
    expect(normalizeDni('DNI 30.111.222')).toBe('30111222');
    expect(normalizeDni('07123456')).toBe('7123456');
    for (const invalid of ['', '0', '00000000', '11111111', '99999999', '12345678', '1234567890', 'sin dni', 'N/A', 'ABCDEF']) {
      expect(normalizeDni(invalid), invalid).toBeNull();
    }
  });
  it.each([
    ['221 555-1234', '5492215551234'],
    ['0221 15 555-1234', '5492215551234'],
    ['+54 9 221 555 1234', '5492215551234'],
    ['11 15 5555 1234', '5491155551234'],
    ['555-1234', null],
    [null, null],
  ])('arma el número de WhatsApp de %s', (input, expected) => {
    expect(whatsappNumber(input)).toBe(expected);
  });
  it('neutraliza fórmulas en CSV y escapa separadores', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell(-5)).toBe('-5');
  });
});
