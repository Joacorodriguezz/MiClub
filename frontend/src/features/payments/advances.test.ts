import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Advance, AdvanceOptions } from '../../shared/types/api';
import { advancedLabel, amountShown, balanceOf, feeOf, fromOptions, fromPublic, monthsOf, peopleIn, receiptAdvances, reviewFacts, slotsOf, totalOf, waiting } from './advances.ts';

const option = (month: number, personId: string | null, disciplineId: string | null, status: 'AVAILABLE' | 'ADVANCED' = 'AVAILABLE') => ({
  year: 2027, month, personId, disciplineId, personName: personId && `Ibarra, ${personId}`, disciplineName: disciplineId,
  amountCents: 1000 * month, quotedDueDate: '2027-01-10', status,
});
const options: AdvanceOptions = {
  year: 2027, priceFrozen: true,
  options: [option(3, 'Camila', 'Fútbol'), option(2, 'Camila', 'Fútbol'), option(2, 'Tomás', null), option(1, 'Tomás', null, 'ADVANCED')],
};

test('un renglón por mes, en orden, con lo que queda por adelantar', () => {
  const items = fromOptions(options);
  const rows = monthsOf(items);
  assert.deepEqual(rows.map((r) => [r.label, r.cents, r.detail]), [
    ['Enero 2027', 0, 'Ya está adelantada'],
    ['Febrero 2027', 4000, 'Fútbol (Camila), Cuota social (Tomás)'],
    ['Marzo 2027', 3000, 'Fútbol (Camila)'],
  ]);
  assert.deepEqual(peopleIn(items), [{ who: 'Camila', name: 'Camila' }, { who: 'Tomás', name: 'Tomás' }]);
  assert.deepEqual(monthsOf(items, 'Tomás').map((r) => [r.label, r.cents]), [['Enero 2027', 0], ['Febrero 2027', 2000]]);
});

test('lo elegido se manda sin importe, y el total se calcula sobre lo elegido', () => {
  const items = fromOptions(options);
  const chosen = new Set(monthsOf(items, 'Camila')[0]!.items.map((i) => i.key));
  assert.deepEqual(slotsOf(options, chosen), [{ year: 2027, month: 2, personId: 'Camila', disciplineId: 'Fútbol' }]);
  assert.equal(totalOf(items, chosen), 2000);
});

test('el link público usa su referencia, y una cuota de la familia entera no nombra a nadie', () => {
  const [item] = fromPublic({ advanceOptions: [{ ref: 'abc', year: 2027, month: 4, firstName: null, disciplineName: null, amountCents: 500, available: true }] });
  assert.equal(item!.key, 'abc');
  assert.equal(feeOf(item!), '');
  assert.deepEqual(peopleIn([item!]), []);
});

test('una cuota adelantada se nombra igual en los dos lados, y la ya aplicada no sigue a la espera', () => {
  const advance = { year: 2027, month: 5, personName: 'Ibarra, Camila', disciplineName: 'Fútbol', status: 'PENDING' } as Advance;
  assert.deepEqual(advancedLabel(advance), { month: 'Mayo 2027', fee: 'Fútbol (Camila)' });
  assert.deepEqual(advancedLabel({ year: 2027, month: 5, firstName: 'Camila', disciplineName: null, amountCents: 1, priceFrozen: true }), { month: 'Mayo 2027', fee: 'Cuota social (Camila)' });
  assert.equal(waiting([advance, { ...advance, status: 'APPLIED' }, { ...advance, status: 'RELEASED' }, { ...advance, status: 'NO_CHARGE' }]).length, 2);
});

test('el importe se propone, pero lo que la persona escribió no se toca', () => {
  // Deuda de 10.000 y un mes de 10.000 elegido; llegó una transferencia de 12.500.
  assert.equal(amountShown(null, 1_000_000), '10.000');
  assert.equal(amountShown(null, 2_000_000), '20.000');
  assert.equal(amountShown('12.500', 2_000_000), '12.500');
  assert.equal(amountShown('', 2_000_000), '');
  assert.deepEqual(balanceOf({ amountCents: 1_250_000, debtCents: 1_000_000, advanceCents: 1_000_000 }), { excessCents: 0, shortCents: 750_000 });
});

test('el recibo cuenta lo adelantado antes y después de emitir la cuota', () => {
  const advance = { year: 2027, month: 5, personName: 'Ibarra, Camila', disciplineName: 'Fútbol', amountCents: 1_000_000, appliedCents: 0, heldCents: 1_000_000, priceFrozen: true, status: 'PENDING' } as Advance;
  assert.deepEqual(receiptAdvances([advance]), [{ name: 'Mayo 2027, Fútbol (Camila)', cents: 1_000_000, note: 'Si la cuota sube, no se cobra la diferencia' }]);
  assert.deepEqual(receiptAdvances([{ ...advance, status: 'APPLIED', appliedCents: 1_000_000, heldCents: 0 }]),
    [{ name: 'Mayo 2027, Fútbol (Camila)', cents: 1_000_000, note: 'Ya se usó para pagar esa cuota' }]);
});

test('un pago para revisar dice todo lo que le pasó, también si no se pudo confirmar el precio', () => {
  const review = { paymentId: 'p', accountId: 'a', accountName: 'Ibarra', reason: 'TRANSFER_EXCESS', excessCents: 0, shortCents: 0, refundedCents: 0, amountCents: 1_000_000, method: 'ONLINE' as const, paidAt: '2027-01-05T12:00:00Z' };
  const text = (r: Partial<typeof review> & { riseCents?: number }) => reviewFacts({ ...review, ...r }).replaceAll('\u00a0', ' ');
  assert.equal(text({ excessCents: 100_000, refundedCents: 50_000 }), 'Sobran $ 1.000. Se devolvieron $ 500');
  assert.equal(text({ reason: 'PRICE_UNCONFIRMED', riseCents: 200_000 }), 'La cuota que adelantó subió $ 2.000 y el medio de cobro no informó cuándo pagó: no se le conservó el precio');
});

test('sobra o falta: pagar menos que la deuda está bien, adelantar sin cubrirla no', () => {
  assert.deepEqual(balanceOf({ amountCents: 500, debtCents: 1000, advanceCents: 0 }), { excessCents: 0, shortCents: 0 });
  assert.deepEqual(balanceOf({ amountCents: 1500, debtCents: 1000, advanceCents: 0 }), { excessCents: 500, shortCents: 0 });
  assert.deepEqual(balanceOf({ amountCents: 1500, debtCents: 1000, advanceCents: 700 }), { excessCents: 0, shortCents: 200 });
});
