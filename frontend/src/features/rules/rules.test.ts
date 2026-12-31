import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advancesKept, freezeExample, joinExample, lateFeeExample, lateFeeOn } from './rules.ts';

const text = (s: string) => s.replaceAll('\u00a0', ' ');

test('el recargo del ejemplo es el que va a cobrar la API', () => {
  assert.equal(lateFeeOn(1_500_000, { fixedCents: 100_000, percentBp: null }), 100_000);
  assert.equal(lateFeeOn(1_500_000, { fixedCents: null, percentBp: 1000 }), 150_000);
  // Al centavo, mitades hacia arriba.
  assert.equal(lateFeeOn(5, { fixedCents: null, percentBp: 1000 }), 1);
  assert.equal(lateFeeOn(4, { fixedCents: null, percentBp: 1000 }), 0);
});

test('el ejemplo dice fechas y total, también de un mes a otro', () => {
  assert.equal(text(lateFeeExample(1_500_000, '2027-01-25', 10, { fixedCents: null, percentBp: 1000 })),
    'Una cuota de $ 15.000 que vence el 25/01/2027 y sigue sin pagarse el 04/02/2027 suma $ 1.500 de recargo. La familia pasa a deber $ 16.500.');
});

test('el precio congelado, con el ejemplo en pesos y lo que ya está adelantado', () => {
  assert.equal(text(freezeExample(true, 2_000_000)), 'Una familia adelanta una cuota de $ 20.000 y después sube a $ 22.000. No paga nada más: el club bonifica los $ 2.000.');
  assert.match(text(freezeExample(false, 2_000_000)), /paga los \$ 2\.000 que faltan/);
  assert.equal(advancesKept({ keepPrice: 0, payDifference: 0 }), '');
  assert.equal(advancesKept({ keepPrice: 3, payDifference: 1 }), 'Cambiar esto no modifica lo ya adelantado. Hoy hay 4 cuotas adelantadas: 3 conservan el precio y 1 paga la diferencia.');
  assert.match(advancesKept({ keepPrice: 1, payDifference: 0 }), /1 cuota adelantada: 1 conserva el precio\.$/);
});

test('el alta a mitad de mes', () => {
  assert.equal(text(joinExample('FULL_MONTH', 1_500_000)), 'Paga $ 15.000, el mes entero.');
  assert.equal(text(joinExample('PRORATED', 1_500_000)), 'Paga $ 7.500, por 15 de los 30 días.');
  assert.match(joinExample('NEXT_MONTH', 1_500_000), /no paga/);
});
