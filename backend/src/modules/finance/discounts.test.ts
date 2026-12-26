import { describe, expect, it } from 'vitest';
import { type BillLine, computeDiscounts, discountOf, formatPercent, formatPesos, percentOf } from './discounts';
import { billsInMonth, isEnrolledIn, monthBounds } from './billing-months';

const line = (key: string, personId: string, base: number, o: Partial<BillLine> = {}): BillLine => ({
  key, personId, accountId: 'acc1', disciplineId: 'futbol', enrollmentId: `enr-${key}`, baseCents: BigInt(base), ...o,
});
const pct = (bp: number) => ({ valueType: 'PERCENT' as const, percentBp: bp });
const fixed = (cents: number) => ({ valueType: 'FIXED' as const, fixedCents: BigInt(cents) });

describe('redondeo de porcentajes', () => {
  it('redondea al centavo con las mitades hacia arriba, en enteros', () => {
    expect(percentOf(1000n, 1000)).toBe(100n); // 10 % de $10
    expect(percentOf(999n, 1000)).toBe(100n); // 99,9 → 100
    expect(percentOf(995n, 1000)).toBe(100n); // 99,5 → 100 (mitad hacia arriba)
    expect(percentOf(994n, 1000)).toBe(99n); // 99,4 → 99
    expect(percentOf(1n, 5000)).toBe(1n); // 0,5 → 1
    expect(percentOf(1n, 4999)).toBe(0n);
    expect(percentOf(333n, 3333)).toBe(111n); // 110,99 → 111
  });
  it('un monto fijo se topa en el precio base y el descuento nunca es negativo', () => {
    expect(discountOf(500n, fixed(800))).toBe(500n);
    expect(discountOf(500n, fixed(200))).toBe(200n);
    expect(discountOf(0n, pct(5000))).toBe(0n);
    expect(discountOf(500n, pct(10000))).toBe(500n);
  });
  it('da formato legible', () => {
    expect(formatPercent(1000)).toBe('10');
    expect(formatPercent(1250)).toBe('12,5');
    expect(formatPercent(1205)).toBe('12,05');
    expect(formatPesos(150000n)).toBe('$ 1.500,00');
    expect(formatPesos(5n)).toBe('$ 0,05');
  });
});

describe('computeDiscounts', () => {
  it('multidisciplina: la disciplina más cara se paga completa y las otras llevan descuento', () => {
    const lines = [line('a', 'p1', 1000), line('b', 'p1', 800, { disciplineId: 'voley' }), line('c', 'p1', 500, { disciplineId: 'natacion' })];
    const result = computeDiscounts({ lines, multiDiscipline: { id: 'r1', kind: 'MULTI_DISCIPLINE', ...pct(1000) }, stack: false });
    expect(result.has('a')).toBe(false);
    expect(result.get('b')?.[0]).toMatchObject({ kind: 'MULTI_DISCIPLINE', cents: 80n, ruleId: 'r1' });
    expect(result.get('c')?.[0]?.cents).toBe(50n);
  });

  it('no hay descuento multidisciplina con una sola disciplina, ni sobre la cuota social', () => {
    const social = line('s', 'p1', 300, { disciplineId: null, enrollmentId: null });
    const result = computeDiscounts({
      lines: [line('a', 'p1', 1000), social], multiDiscipline: { id: 'r1', kind: 'MULTI_DISCIPLINE', ...pct(1000) }, stack: false,
    });
    expect(result.size).toBe(0);
  });

  it('hermano de la familia: paga completo quien más debe y los demás llevan descuento en cada cuota', () => {
    const lines = [
      line('a', 'p1', 1000), line('b', 'p2', 600, { disciplineId: 'voley' }), line('c', 'p2', 400, { disciplineId: 'natacion' }),
    ];
    const result = computeDiscounts({ lines, sibling: { id: 'h', kind: 'SIBLING', scope: 'FAMILY', ...pct(2000) }, stack: false });
    expect(result.has('a')).toBe(false);
    expect(result.get('b')?.[0]?.cents).toBe(120n);
    expect(result.get('c')?.[0]?.cents).toBe(80n);
  });

  it('hermano de la misma disciplina: solo cuentan los que practican la misma', () => {
    const lines = [
      line('a', 'p1', 1000), line('b', 'p2', 1000), line('c', 'p3', 700, { disciplineId: 'voley' }),
    ];
    const result = computeDiscounts({ lines, sibling: { id: 'h', kind: 'SIBLING', scope: 'SAME_DISCIPLINE', ...fixed(300) }, stack: false });
    // p1 y p2 empatan en fútbol: paga completo el de menor id, descuenta el otro. p3 está solo en vóley.
    expect([...result.keys()]).toEqual(['b']);
    expect(result.get('b')?.[0]?.cents).toBe(300n);
  });

  it('hermano de la familia suma a hermanos aunque practiquen distinta disciplina', () => {
    const lines = [line('a', 'p1', 1000), line('c', 'p3', 700, { disciplineId: 'voley' })];
    const family = computeDiscounts({ lines, sibling: { id: 'h', kind: 'SIBLING', scope: 'FAMILY', ...pct(1000) }, stack: false });
    const same = computeDiscounts({ lines, sibling: { id: 'h', kind: 'SIBLING', scope: 'SAME_DISCIPLINE', ...pct(1000) }, stack: false });
    expect(family.get('c')?.[0]?.cents).toBe(70n);
    expect(same.size).toBe(0);
  });

  it('por defecto no se acumulan: gana el mayor, y a igual monto la beca sobre el hermano', () => {
    const lines = [line('a', 'p1', 1000), line('b', 'p1', 1000, { disciplineId: 'voley' })];
    const scholarships = [{ id: 'beca', personId: 'p1', disciplineId: 'voley', reason: 'x', ...pct(500) }];
    const result = computeDiscounts({
      lines, multiDiscipline: { id: 'r1', kind: 'MULTI_DISCIPLINE', ...pct(1000) }, scholarships, stack: false,
    });
    expect(result.get('b')).toHaveLength(1);
    expect(result.get('b')?.[0]).toMatchObject({ kind: 'MULTI_DISCIPLINE', cents: 100n });

    const tie = computeDiscounts({
      lines, multiDiscipline: { id: 'r1', kind: 'MULTI_DISCIPLINE', ...pct(1000) },
      scholarships: [{ id: 'beca', personId: 'p1', disciplineId: 'voley', reason: 'x', ...pct(1000) }], stack: false,
    });
    expect(tie.get('b')?.[0]?.kind).toBe('SCHOLARSHIP');
  });

  it('acumulando: se suman sobre el precio base y el total se topa en el precio', () => {
    const lines = [line('a', 'p1', 1000), line('b', 'p1', 1000, { disciplineId: 'voley' })];
    const scholarships = [{ id: 'beca', personId: 'p1', disciplineId: 'voley', reason: 'x', ...pct(9500) }];
    const result = computeDiscounts({
      lines, multiDiscipline: { id: 'r1', kind: 'MULTI_DISCIPLINE', ...pct(1000) }, scholarships, stack: true,
    });
    const applied = result.get('b') ?? [];
    expect(applied.map((d) => d.cents)).toEqual([950n, 50n]);
    expect(applied.reduce((acc, d) => acc + d.cents, 0n)).toBe(1000n);
  });

  it('una beca total deja el cargo en cero, nunca negativo', () => {
    const lines = [line('a', 'p1', 1000), line('s', 'p1', 300, { disciplineId: null, enrollmentId: null })];
    const result = computeDiscounts({
      lines, scholarships: [{ id: 'beca', personId: 'p1', disciplineId: null, reason: 'Hijo de personal', ...pct(10000) }], stack: true,
    });
    expect(result.get('a')?.[0]).toMatchObject({ cents: 1000n, kind: 'SCHOLARSHIP' });
    expect(result.get('a')?.[0]?.reason).toContain('Beca total: Hijo de personal');
    expect(result.get('s')?.[0]?.cents).toBe(300n);
  });

  it('una beca de una disciplina no toca las demás cuotas del socio', () => {
    const lines = [line('a', 'p1', 1000), line('b', 'p1', 1000, { disciplineId: 'voley' })];
    const result = computeDiscounts({
      lines, scholarships: [{ id: 'beca', personId: 'p1', disciplineId: 'voley', reason: 'x', ...fixed(1500) }], stack: false,
    });
    expect([...result.keys()]).toEqual(['b']);
    expect(result.get('b')?.[0]?.cents).toBe(1000n);
  });
});

describe('meses que se cobran', () => {
  it('sin lista se cobra todo el año; con lista, solo esos meses', () => {
    expect(billsInMonth(null, 1)).toBe(true);
    expect(billsInMonth([3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 2)).toBe(false);
    expect(billsInMonth([3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 3)).toBe(true);
  });
  it('límites del mes, con febrero bisiesto', () => {
    expect(monthBounds(2028, 2)).toEqual({ first: '2028-02-01', last: '2028-02-29' });
    expect(monthBounds(2026, 12)).toEqual({ first: '2026-12-01', last: '2026-12-31' });
  });
  it('la inscripción se cobra el mes del alta y el de la baja, y no el siguiente', () => {
    const e = { startedOn: '2026-05-20', endedOn: '2026-07-15' };
    expect(isEnrolledIn(e, 2026, 4)).toBe(false);
    expect(isEnrolledIn(e, 2026, 5)).toBe(true);
    expect(isEnrolledIn(e, 2026, 7)).toBe(true);
    expect(isEnrolledIn(e, 2026, 8)).toBe(false);
    expect(isEnrolledIn({ startedOn: '2026-05-20', endedOn: null }, 2027, 1)).toBe(true);
    expect(isEnrolledIn({ startedOn: '2026-05-20', endedOn: '2026-05-31' }, 2026, 6)).toBe(false);
  });
});
