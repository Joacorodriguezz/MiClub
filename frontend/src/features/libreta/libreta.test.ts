import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Statement } from '../../shared/types/api';
import { cellVoice, debtByPerson, type LibretaCell, type LibretaLine, monthlyPrice, movements, stripPaths, tenths } from './libreta.ts';

const cell = (month: number, state: LibretaCell['state'], extra: Partial<LibretaCell> = {}): LibretaCell => ({
  month, state, dueDate: '2026-05-10', amountCents: 0, adjustedCents: 0, netCents: 0, paidCents: 0, remainingCents: 0, paidOn: null, overdue: false, ...extra,
});
const line = (months: LibretaCell[]): LibretaLine => ({ disciplineId: null, name: 'Fútbol', months, totals: { paidCents: 0, debtCents: 0, overdueCents: 0 } });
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
      { id: 'p', amountCents: 18_000, appliedCents: 18_000, method: 'CASH', paidAt: '2026-04-05T15:00:00Z', externalReference: null, reversal: null },
      { id: 'q', amountCents: 5_000, appliedCents: 0, method: 'CASH', paidAt: '2026-05-05T15:00:00Z', externalReference: null, reversal: { reason: 'Era de otro', createdAt: '2026-05-06T15:00:00Z' } },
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
  const [row] = movements({ charges: [], payments: [{ id: 'p', amountCents: 1, appliedCents: 0, method: 'CASH', paidAt: '2026-05-01T01:00:00Z', externalReference: null, reversal: null }] });
  assert.equal(row!.date, '2026-04-30');
});

test('la deuda se reparte por integrante y lo que no tiene socio queda aparte', () => {
  const { people, account } = debtByPerson({ charges: [charge('a', 4, 100, { personId: 'x' }), charge('b', 5, 50, { personId: 'x' }), charge('c', 5, 30)] });
  assert.equal(people.get('x'), 150);
  assert.equal(account, 30);
});

test('el precio sale del último mes cobrado', () => {
  assert.match(monthlyPrice(line([cell(1, 'PAID', { netCents: 1_000_000 }), cell(2, 'DUE', { netCents: 1_900_000, adjustedCents: 100_000 }), cell(3, 'NOT_ISSUED')])), /^\$\s19\.000 por mes, con descuento$/);
  assert.equal(monthlyPrice(line([cell(1, 'SCHOLARSHIP')])), 'Beca total');
  assert.equal(monthlyPrice(line([cell(1, 'NOT_ISSUED')])), '');
});

test('cada casillero se dice con palabras', () => {
  assert.match(cellVoice(cell(5, 'PARTIAL', { remainingCents: 950_000 })), /^mayo: pagó una parte, falta \$\s9\.500$/);
  assert.match(cellVoice(cell(5, 'PAID', { paidOn: '2020-05-03' })), /^mayo: pagó el 3\/5\/2020$/);
});

test('la escala tiene siempre diez casilleros y se llena por cuartos', () => {
  assert.deepEqual(tenths(76), [100, 100, 100, 100, 100, 100, 100, 50, 0, 0]);
  assert.deepEqual(tenths(0), Array(10).fill(0));
  assert.deepEqual(tenths(100), Array(10).fill(100));
});

test('la miniatura junta los meses iguales en un trazo y deja en blanco lo no emitido', () => {
  assert.deepEqual(stripPaths('FFPPDD').map(([s]) => s), ['P', 'D']);
  assert.deepEqual(stripPaths('FFFF'), []);
});
