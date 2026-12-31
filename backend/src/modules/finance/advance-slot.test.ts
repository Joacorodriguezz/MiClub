import { describe, expect, it } from 'vitest';
import { planIntentAdvances } from './advance-slot';

const fee = (month: number, personId: string | null = null) => ({ year: 2027, month, personId, disciplineId: null, amountCents: 100n });
const [july, august] = [fee(7), fee(8)];

describe('reserva de un cobro con menos plata que la cotizada', () => {
  it.each([['julio, agosto', [july, august]], ['agosto, julio', [august, july]]])(
    'elegidas %s: se reserva la más vieja', (_, quoted) => {
      // 200 cobrados con 100 de deuda al acreditar: entra una sola cuota.
      expect(planIntentAdvances(quoted, new Set(), new Set(), 200n, 100n)).toEqual({ reserve: [july], shortCents: 100n });
    });

  it('dentro del mismo mes el orden también es fijo', () => {
    const [ana, beto] = [fee(7, 'a'), fee(7, 'b')];
    for (const quoted of [[ana, beto], [beto, ana]]) {
      expect(planIntentAdvances(quoted, new Set(), new Set(), 100n, 0n).reserve).toEqual([ana]);
    }
  });
});
