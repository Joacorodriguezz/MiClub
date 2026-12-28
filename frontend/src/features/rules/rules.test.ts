import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinExample, lateFeeExample, lateFeeOn } from './rules.ts';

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

test('el alta a mitad de mes', () => {
  assert.equal(text(joinExample('FULL_MONTH', 1_500_000)), 'Paga $ 15.000, el mes entero.');
  assert.equal(text(joinExample('PRORATED', 1_500_000)), 'Paga $ 7.500, por 15 de los 30 días.');
  assert.match(joinExample('NEXT_MONTH', 1_500_000), /no paga/);
});
