import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Statement } from '../../shared/types/api';
import { activeMonths, cellVoice, groupsOf, type Libreta, type LibretaCell, type LibretaLine, movements, otherYearsRows, owedMonths, owedRows } from './libreta.ts';

const cell = (month: number, state: LibretaCell['state'], extra: Partial<LibretaCell> = {}): LibretaCell => ({
  month, state, dueDate: '2026-05-10', amountCents: 0, adjustedCents: 0, netCents: 0, paidCents: 0, remainingCents: 0, paidOn: null, overdue: false, ...extra,
});
const line = (months: LibretaCell[]): LibretaLine => ({ disciplineId: null, name: 'Fútbol', months: months.map((c) => ({ lateFee: null, ...c })), totals: { paidCents: 0, debtCents: 0, overdueCents: 0, lateFeeDebtCents: 0 } });
type Charge = Statement['charges'][number];
const charge = (id: string, month: number, amountCents: number, extra: Partial<Charge> = {}): Charge => ({
  id, period: { year: 2026, month }, personId: null, disciplineId: null, concept: `Cuota ${month}`, dueDate: `2026-0${month}-10`, amountCents,
  adjustedCents: 0, paidCents: 0, outstandingCents: amountCents, overdue: false, status: 'PENDING', adjustments: [], ...extra,
});

test('los movimientos cierran con lo que debe la familia', () => {
  const rows = movements({
    charges: [
      // Un descuento automático ya viene restado; una anulación a mano es un renglón propio.
      charge('a', 4, 20_000, { adjustments: [{ type: 'DISCOUNT', kind: 'SIBLING', amountCents: 2_000, reason: 'Hermano', createdAt: '2026-04-01T12:00:00Z' }] }),
      charge('b', 5, 20_000, { adjustments: [{ type: 'VOID', kind: null, amountCents: 20_000, reason: 'Se cargó mal', createdAt: '2026-05-08T12:00:00Z' }] }),
      charge('c', 6, 20_000, { adjustments: [{ type: 'DISCOUNT', kind: 'SCHOLARSHIP', amountCents: 20_000, reason: 'Beca', createdAt: '2026-06-01T12:00:00Z' }] }),
    ],
    payments: [
      { id: 'p', amountCents: 18_000, appliedCents: 18_000, method: 'CASH', provider: null, providerName: null, paidAt: '2026-04-05T15:00:00Z', externalReference: null, refundedCents: 0, reversal: null },
      { id: 'q', amountCents: 5_000, appliedCents: 0, method: 'CASH', provider: null, providerName: null, paidAt: '2026-05-05T15:00:00Z', externalReference: null, refundedCents: 0, reversal: { reason: 'Era de otro', createdAt: '2026-05-06T15:00:00Z' } },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.date, r.text, r.amountCents, r.balanceCents]).reverse(), [
    ['2026-04-01', 'Cuota 4', 18_000, 18_000],
    ['2026-04-05', 'Pago', -18_000, 0],
    ['2026-05-01', 'Cuota 5', 20_000, 20_000],
    ['2026-05-05', 'Pago', -5_000, 15_000],
    ['2026-05-06', 'Pago revertido', 5_000, 20_000],
    ['2026-05-08', 'Anulación: Cuota 5', -20_000, 0],
  ]);
});

test('un pago cerca de la medianoche cuenta en el día de Argentina', () => {
  const [row] = movements({ charges: [], payments: [{ id: 'p', amountCents: 1, appliedCents: 0, method: 'CASH', provider: null, providerName: null, paidAt: '2026-05-01T01:00:00Z', externalReference: null, refundedCents: 0, reversal: null }] });
  assert.equal(row!.date, '2026-04-30');
});

test('la tabla del año agrupa por integrante, deja afuera lo que no se cobró y muestra solo los meses con movimiento', () => {
  const owing = { ...line([cell(3, 'PAID'), cell(4, 'DUE', { remainingCents: 500 }), cell(5, 'NOT_ISSUED')]), totals: { paidCents: 0, debtCents: 500, overdueCents: 500, lateFeeDebtCents: 0 } };
  const none = line([cell(1, 'NO_CHARGE'), cell(3, 'NOT_ISSUED')]);
  const nothing = { debtCents: 0, overdueCents: 0 };
  const libreta: Libreta = {
    year: 2026, today: '2026-05-01', otherYears: { ...nothing, lateFeeDebtCents: 0 }, totals: nothing,
    people: [
      { personId: 'a', name: 'Acosta, Ana', status: 'ACTIVE', lines: [owing, none], totals: nothing },
      { personId: 'b', name: 'Acosta, Bruno', status: 'ACTIVE', lines: [none], totals: nothing },
    ],
    accountLine: { ...line([cell(6, 'VOIDED')]), name: 'De la cuenta' },
  };
  const groups = groupsOf(libreta);
  assert.deepEqual(groups.map((g) => [g.name, g.debtCents, g.lines.length]), [['Ana', 500, 1], ['De la cuenta', 0, 1]]);
  assert.deepEqual(activeMonths(groups), [3, 4, 6]);
});

test('lo de otros años separa el recargo por mora, y no deja un renglón en cero', () => {
  const rows = (debtCents: number, lateFeeDebtCents: number) => otherYearsRows({ otherYears: { debtCents, overdueCents: debtCents, lateFeeDebtCents } }).map((r) => [r.name, r.detail, r.cents]);
  assert.deepEqual(rows(16_500, 1_500), [['De otros años', undefined, 15_000], ['Recargo por mora', 'De otros años', 1_500]]);
  assert.deepEqual(rows(15_000, 0), [['De otros años', undefined, 15_000]]);
  assert.deepEqual(rows(1_500, 1_500), [['Recargo por mora', 'De otros años', 1_500]]);
  assert.deepEqual(rows(0, 0), []);
});

test('los meses que debe se dicen corto', () => {
  const owes = (...months: number[]) => owedMonths(line(months.map((m) => cell(m, 'DUE', { remainingCents: 1 }))));
  assert.equal(owes(9, 10, 11, 12), 'sep a dic, 4 meses');
  assert.equal(owes(3, 5, 7), 'mar, may y jul, 3 meses');
  assert.equal(owes(11, 12), 'nov y dic, 2 meses');
  assert.equal(owes(3), 'marzo');
  assert.equal(owes(), '');
});

test('cada mes se dice con palabras', () => {
  assert.match(cellVoice(cell(5, 'PARTIAL', { remainingCents: 950_000 })), /^mayo: pagó una parte, falta \$\s9\.500$/);
  assert.match(cellVoice(cell(5, 'PAID', { paidOn: '2020-05-03' })), /^mayo: pagó el 3\/5\/2020$/);
});

test('un mes con la cuota paga y el recargo sin pagar lo dice, y el recargo va en su renglón', () => {
  const late = cell(9, 'DUE', { remainingCents: 100_000, overdue: true });
  const paid = { ...cell(9, 'PAID', { paidOn: '2026-10-02' }), lateFee: late };
  assert.match(cellVoice(paid).replaceAll('\u00a0', ' '), /^septiembre: pagó .*\. Debe \$ 1\.000 de recargo por mora$/);
  const owing = { ...line([]), months: [paid, { ...cell(10, 'DUE', { remainingCents: 1_500_000 }), lateFee: null }], totals: { paidCents: 0, debtCents: 1_600_000, overdueCents: 1_600_000, lateFeeDebtCents: 100_000 } };
  assert.deepEqual(owedRows({ key: 'p', name: 'Ana', debtCents: 1_600_000, lines: [owing] }).map((r) => [r.name, r.detail, r.cents]), [
    ['Fútbol', 'octubre', 1_500_000], ['Recargo por mora', 'Fútbol, septiembre', 100_000],
  ]);
});

test('el precio congelado es un renglón propio, y si se anula el pago la cuota vuelve a deber', () => {
  const freeze = { type: 'DISCOUNT' as const, kind: 'PRICE_FREEZE', reason: 'Precio congelado por pago adelantado' };
  const charge = {
    id: 'c1', period: { year: 2027, month: 3 }, personId: null, disciplineId: null, concept: 'Cuota marzo 2027', dueDate: '2027-03-10',
    amountCents: 2_200, adjustedCents: 0, paidCents: 0, outstandingCents: 2_200, overdue: false, status: 'PENDING' as const,
    adjustments: [
      { ...freeze, amountCents: 200, createdAt: '2027-03-01T15:00:00Z' },
      { ...freeze, amountCents: -200, createdAt: '2027-03-05T15:00:00Z' },
    ],
  };
  assert.deepEqual(movements({ charges: [charge], payments: [] }).map((m) => [m.text, m.amountCents, m.balanceCents]), [
    ['Se quitó el precio congelado: Cuota marzo 2027', 200, 2_200],
    ['Precio congelado por adelantar: Cuota marzo 2027', -200, 2_000],
    ['Cuota marzo 2027', 2_200, 2_200],
  ]);
});

test('lo que devolvió el medio de cobro deja de estar a favor', () => {
  const payment = {
    id: 'p1', amountCents: 5_000, appliedCents: 3_000, method: 'ONLINE' as const, provider: 'x', providerName: 'X', paidAt: '2027-03-05T15:00:00Z',
    externalReference: null, reversal: null, refundedCents: 4_000,
  };
  assert.deepEqual(movements({ charges: [], payments: [payment] }).map((m) => [m.text, m.balanceCents]), [['Devolución de parte del pago', -3_000], ['Pago', -5_000]]);
});
