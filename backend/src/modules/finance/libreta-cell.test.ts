import { describe, expect, it } from 'vitest';
import { type CellCharge, resolveCell, worstPerMonth } from './libreta-cell';

const charge = (over: Partial<CellCharge> = {}): CellCharge => ({
  amountCents: 10_000n, adjustedCents: 0n, hasVoid: false, hasScholarship: false, paidCents: 0n, lastPaidOn: null,
  dueDate: '2026-03-10', ...over,
});

describe('estado de un casillero de la libreta', () => {
  it('sin cargo: sin cobro si el mes ya se emitió, sin emitir si no', () => {
    expect(resolveCell(3, [], true, '2026-06-01').state).toBe('NO_CHARGE');
    expect(resolveCell(3, [], false, '2026-06-01').state).toBe('NOT_ISSUED');
  });

  it('pago con el día en que se terminó de pagar', () => {
    const cell = resolveCell(3, [charge({ paidCents: 10_000n, lastPaidOn: '2026-03-09' })], true, '2026-06-01');
    expect(cell).toMatchObject({ state: 'PAID', paidOn: '2026-03-09', remainingCents: 0n, overdue: false });
  });

  it('adeudado: vencido o no según el día', () => {
    expect(resolveCell(3, [charge()], true, '2026-03-10')).toMatchObject({ state: 'DUE', overdue: false, remainingCents: 10_000n });
    expect(resolveCell(3, [charge()], true, '2026-03-11')).toMatchObject({ state: 'DUE', overdue: true });
  });

  it('parcial: cuánto falta', () => {
    expect(resolveCell(3, [charge({ paidCents: 4_000n })], true, '2026-06-01'))
      .toMatchObject({ state: 'PARTIAL', paidCents: 4_000n, remainingCents: 6_000n, paidOn: null, overdue: true });
  });

  it('anulado y becado: lo que se cobra es cero', () => {
    expect(resolveCell(3, [charge({ adjustedCents: 10_000n, hasVoid: true })], true, '2026-06-01').state).toBe('VOIDED');
    expect(resolveCell(3, [charge({ adjustedCents: 10_000n, hasScholarship: true })], true, '2026-06-01').state).toBe('SCHOLARSHIP');
  });

  it('una beca parcial no cambia el estado: se paga lo que queda', () => {
    const cell = resolveCell(3, [charge({ adjustedCents: 5_000n, hasScholarship: true, paidCents: 5_000n, lastPaidOn: '2026-03-02' })], true, '2026-06-01');
    expect(cell).toMatchObject({ state: 'PAID', netCents: 5_000n, adjustedCents: 5_000n });
  });

  it('anular lo que falta de una cuota pagada en parte la deja como pagada', () => {
    const cell = resolveCell(3, [charge({ adjustedCents: 6_000n, hasVoid: true, paidCents: 4_000n, lastPaidOn: '2026-03-02' })], true, '2026-06-01');
    expect(cell.state).toBe('PAID');
  });
});

describe('miniatura de meses', () => {
  it('toma el peor estado de cada mes entre todas las cuotas', () => {
    const paid = Array.from({ length: 12 }, (_, i) => resolveCell(i + 1, [charge({ paidCents: 10_000n, lastPaidOn: '2026-01-01' })], true, '2026-12-31'));
    const mixed = paid.map((c, i) => (i === 2 ? resolveCell(3, [charge()], true, '2026-12-31') : i === 3 ? resolveCell(4, [charge({ paidCents: 1n })], true, '2026-12-31') : c));
    expect(worstPerMonth([paid, mixed])).toBe('PPDAPPPPPPPP');
    expect(worstPerMonth([paid])).toBe('PPPPPPPPPPPP');
    expect(worstPerMonth([])).toBe('NNNNNNNNNNNN');
  });
});
