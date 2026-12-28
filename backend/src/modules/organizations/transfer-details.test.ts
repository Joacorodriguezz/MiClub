import { describe, expect, it } from 'vitest';
import { isValidCbu, transferDetailsBody } from './transfer-details';

// Un CBU de ejemplo muy difundido y un CVU inventado, con sus dígitos verificadores calculados a mano.
const CBU = '2850590940090418135201';
const CVU = '0000003100010000000009';

describe('CBU y CVU', () => {
  it('acepta los que tienen bien los dos dígitos verificadores', () => {
    expect(isValidCbu(CBU)).toBe(true);
    expect(isValidCbu(CVU)).toBe(true);
  });

  it('rechaza cualquier dígito cambiado, en los dos bloques', () => {
    for (let i = 0; i < 22; i += 1) {
      const wrong = CBU.slice(0, i) + String((Number(CBU[i]) + 1) % 10) + CBU.slice(i + 1);
      expect(isValidCbu(wrong), `dígito ${i + 1}`).toBe(false);
    }
  });

  it('rechaza otro largo, letras y todos ceros', () => {
    for (const value of ['', CBU.slice(1), `${CBU}0`, `${CBU.slice(0, 21)}x`, '0'.repeat(22)]) expect(isValidCbu(value)).toBe(false);
  });
});

describe('datos para transferir', () => {
  it('limpia los separadores del CBU y toma lo vacío como sin dato', () => {
    expect(transferDetailsBody.parse({ alias: ' ', cbu: '28505909 4009-0418135201', holder: ' Club ', notes: '' }))
      .toEqual({ alias: null, cbu: CBU, holder: 'Club', notes: null });
  });

  it('exige el titular, y no guarda un titular sin alias ni CBU', () => {
    expect(transferDetailsBody.safeParse({ alias: 'club.gransur' }).success).toBe(false);
    expect(transferDetailsBody.safeParse({ holder: 'Club' }).success).toBe(false);
    expect(transferDetailsBody.safeParse({ alias: 'corto', holder: 'Club' }).success).toBe(false);
    expect(transferDetailsBody.safeParse({}).success).toBe(true);
  });
});
