import { describe, expect, it } from 'vitest';
import { todayInArgentina } from '../../shared/utils/dates';
import { computeDiscounts } from './discounts';
import { lateFeeCents, lateFeeDate } from './late-fee';
import { chargeForJoin, type JoinProration } from './proration';

const cents = (rule: JoinProration, price: bigint, startedOn: string, year: number, month: number) => {
  const r = chargeForJoin(rule, price, startedOn, year, month);
  return r.deferred ? 'deferred' : r.cents;
};

describe('alta a mitad de mes', () => {
  it('mes completo: no cambia nada', () => {
    expect(cents('FULL_MONTH', 30_000n, '2026-03-31', 2026, 3)).toBe(30_000n);
  });

  it('proporcional: incluye el día del alta y respeta los días de cada mes (febrero y bisiesto)', () => {
    expect(cents('PRORATED', 28_000n, '2026-02-15', 2026, 2)).toBe(14_000n); // 14 de 28
    expect(cents('PRORATED', 29_000n, '2028-02-29', 2028, 2)).toBe(1_000n); // 1 de 29
    expect(cents('PRORATED', 28_000n, '2026-02-28', 2026, 2)).toBe(1_000n);
    expect(cents('PRORATED', 31_000n, '2026-03-31', 2026, 3)).toBe(1_000n);
    expect(cents('PRORATED', 30_000n, '2026-04-02', 2026, 4)).toBe(29_000n);
  });

  it('redondea al centavo con las mitades hacia arriba, en enteros', () => {
    expect(cents('PRORATED', 100n, '2026-04-16', 2026, 4)).toBe(50n); // 15 de 30
    expect(cents('PRORATED', 1n, '2026-04-16', 2026, 4)).toBe(1n); // 0,5 sube
    expect(cents('PRORATED', 1n, '2026-04-17', 2026, 4)).toBe(0n);
    expect(cents('PRORATED', 10_000n, '2026-03-22', 2026, 3)).toBe(3_226n); // 10/31 = 3.225,8
    expect(cents('PRORATED', 9_007_199_254_740_993n, '2026-04-16', 2026, 4)).toBe(4_503_599_627_370_497n);
  });

  it('el día 1 es el mes completo y un alta anterior también', () => {
    for (const rule of ['PRORATED', 'NEXT_MONTH'] as const) {
      expect(cents(rule, 500n, '2026-03-01', 2026, 3)).toBe(500n);
      expect(cents(rule, 500n, '2025-12-20', 2026, 3)).toBe(500n);
    }
  });

  it('desde el mes siguiente: el mes del alta no se cobra, el siguiente sí', () => {
    expect(cents('NEXT_MONTH', 500n, '2026-03-02', 2026, 3)).toBe('deferred');
    expect(cents('NEXT_MONTH', 500n, '2026-03-02', 2026, 4)).toBe(500n);
    expect(cents('PRORATED', 500n, '2026-04-10', 2026, 3)).toBe('deferred');
  });

  it('un descuento fijo se calcula después del proporcional y se topa en él: nunca negativo', () => {
    const base = cents('PRORATED', 31_000n, '2026-03-31', 2026, 3) as bigint;
    const discounts = computeDiscounts({
      lines: [{ key: 's:1', accountId: 'a', personId: 'p', disciplineId: null, enrollmentId: null, baseCents: base }],
      scholarships: [{ id: 'b', personId: 'p', disciplineId: null, reason: 'x', valueType: 'FIXED', fixedCents: 5_000n }],
      stack: false,
    });
    expect(discounts.get('s:1')![0]!.cents).toBe(1_000n);
  });
});

describe('recargo por mora', () => {
  it('porcentaje sobre lo que falta, al centavo; monto fijo entero; nada si no falta', () => {
    expect(lateFeeCents(12_345n, { type: 'PERCENT', percentBp: 1000 })).toBe(1_235n);
    expect(lateFeeCents(4n, { type: 'PERCENT', percentBp: 1000 })).toBe(0n);
    expect(lateFeeCents(1n, { type: 'FIXED', fixedCents: 500n })).toBe(500n);
    expect(lateFeeCents(0n, { type: 'FIXED', fixedCents: 500n })).toBe(0n);
  });

  it('el día del recargo cruza fin de mes y febrero, y cuenta desde la emisión si salió vencida', () => {
    expect(lateFeeDate('2026-02-28', '2026-02-01', 1)).toBe('2026-03-01');
    expect(lateFeeDate('2028-02-28', '2028-02-01', 1)).toBe('2028-02-29');
    expect(lateFeeDate('2026-12-31', '2026-12-01', 5)).toBe('2027-01-05');
    expect(lateFeeDate('2026-03-10', '2026-03-20', 5)).toBe('2026-03-25');
  });

  it('el día cambia a las 0 de Argentina, no de UTC', () => {
    expect(todayInArgentina(new Date('2026-03-11T02:59:59.000Z'))).toBe('2026-03-10');
    expect(todayInArgentina(new Date('2026-03-11T03:00:00.000Z'))).toBe('2026-03-11');
  });
});
