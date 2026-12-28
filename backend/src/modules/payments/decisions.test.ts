import { describe, expect, it } from 'vitest';
import { needsRefresh, selectCharges, unlistedCutoff } from './decisions';

const charges = [
  { id: 'a', concept: 'Cuota agosto', outstandingCents: 100n },
  { id: 'b', concept: 'Cuota septiembre', outstandingCents: 50n },
  { id: 'c', concept: 'Cuota julio', outstandingCents: 0n },
];

describe('decisiones de cobro', () => {
  it('cobra lo pendiente, o la parte elegida', () => {
    expect(selectCharges(charges, undefined)).toEqual({ chargeIds: ['a', 'b'], amountCents: 150n, title: '2 cuotas del club' });
    expect(selectCharges(charges, ['b', 'c'])).toEqual({ chargeIds: ['b'], amountCents: 50n, title: 'Cuota septiembre' });
    expect(selectCharges(charges, ['c'])).toBeNull();
  });

  it('renueva cuando falta menos que el margen', () => {
    const now = new Date('2026-09-01T00:00:00Z');
    expect(needsRefresh(new Date(now.getTime() + 999), now, 1000)).toBe(true);
    expect(needsRefresh(new Date(now.getTime() + 1000), now, 1000)).toBe(false);
  });

  it('da margen a lo asentado antes de un cambio de cuenta', () => {
    expect(unlistedCutoff(null)).toBeNull();
    expect(unlistedCutoff(new Date('2026-09-01T00:00:00Z'))).toEqual(new Date('2026-09-01T00:05:00Z'));
  });
});
