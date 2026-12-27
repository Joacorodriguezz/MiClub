import assert from 'node:assert/strict';
import test from 'node:test';
import { currentSeason, discountText, disciplineSummary, missingYears, monthsText, nextYears, parsePercent, percentText, readDiscount, scholarshipText, yearsText } from './sports.ts';

test('los meses de cobro se leen de corrido', () => {
  assert.equal(monthsText(null), 'todo el año');
  assert.equal(monthsText([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), 'todo el año');
  assert.equal(monthsText([12, 3, 4, 5, 6, 7, 8, 9, 10, 11]), 'de marzo a diciembre');
  assert.equal(monthsText([7, 1, 3]), 'solo enero, marzo y julio');
  assert.equal(monthsText([3, 4]), 'solo marzo y abril');
});

test('la próxima categoría sigue con los años anteriores y del mismo ancho', () => {
  assert.deepEqual(nextYears([], 2026), { birthYearFrom: 2020, birthYearTo: 2020 });
  assert.deepEqual(nextYears([{ birthYearFrom: 2014, birthYearTo: 2015 }, { birthYearFrom: 2012, birthYearTo: 2013 }], 2026), { birthYearFrom: 2010, birthYearTo: 2011 });
});

test('avisa los años que quedaron en el medio', () => {
  assert.deepEqual(missingYears([{ birthYearFrom: 2014, birthYearTo: 2015 }, { birthYearFrom: 2010, birthYearTo: 2011 }]), [2012, 2013]);
  assert.deepEqual(missingYears([]), []);
  assert.equal(yearsText({ birthYearFrom: 2012, birthYearTo: 2012 }), 'Nacidos en 2012');
});

test('la temporada que se muestra es la que está en curso, o la última que empezó', () => {
  const s = (year: number) => ({ id: String(year), year, startsOn: `${year}-03-01`, endsOn: `${year}-12-31` });
  assert.equal(currentSeason([s(2027), s(2026)], '2026-12-27')!.year, 2026);
  assert.equal(currentSeason([s(2027), s(2026)], '2027-01-15')!.year, 2026);
  assert.equal(currentSeason([s(2027)], '2026-12-27')!.year, 2027);
  assert.equal(currentSeason([], '2026-12-27'), null);
});

test('los porcentajes se leen sin decimales de por medio', () => {
  assert.equal(parsePercent('12,5 %'), 1250);
  assert.equal(parsePercent('100'), 10000);
  for (const bad of ['0', '101', '', 'diez', '1,234']) assert.equal(parsePercent(bad), null);
  assert.equal(percentText(1250), '12,5');
});

test('un descuento se dice como lo diría el tesorero', () => {
  assert.equal(discountText({ valueType: 'PERCENT', percentBp: 1000, fixedCents: null }), '10 % menos');
  assert.equal(discountText({ valueType: 'PERCENT', percentBp: 10000, fixedCents: null }), 'no paga');
  assert.deepEqual(readDiscount('FIXED', '1.500'), { valueType: 'FIXED', percentBp: null, fixedCents: 150000 });
  assert.equal(scholarshipText({ valueType: 'PERCENT', percentBp: 10000, fixedCents: null, disciplineName: null }), 'no paga nada');
  assert.equal(scholarshipText({ valueType: 'PERCENT', percentBp: 2500, fixedCents: null, disciplineName: 'Fútbol' }), '25 % menos en Fútbol');
  assert.equal(readDiscount('FIXED', '0'), null);
  assert.equal(disciplineSummary({ id: '1', name: 'Vóley', activeEnrollments: 1, leagues: [] }), '1 inscripto. Falta la liga');
});
