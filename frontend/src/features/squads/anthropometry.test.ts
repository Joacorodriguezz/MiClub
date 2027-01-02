import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measuredGroups, readSession, SITE_GROUPS, siteText } from './anthropometry.ts';

const read = (typed: Record<string, string>) => readSession((key) => typed[key] ?? '');

test('los pliegues van en milímetros y lo demás en centímetros', () => {
  assert.deepEqual(read({ tricepsFold: '9,5', waistGirth: '62.3', humerusBreadth: '5,85' }), { values: { tricepsFold: 95, waistGirth: 6230, humerusBreadth: 585 } });
  const [folds, girths] = SITE_GROUPS;
  assert.equal(siteText(95, folds!), '9,5');
  assert.equal(siteText(6230, girths!), '62,3');
  assert.equal(siteText(null, girths!), '');
});

test('un número imposible dice cuál revisar, y sin ninguna medida no se guarda', () => {
  assert.deepEqual(read({ tricepsFold: '9', waistGirth: '623' }), { error: 'Revisá cintura, en perímetros: va en centímetros, entre 5 y 200.' });
  assert.deepEqual(read({ calfFold: 'nueve' }), { error: 'Revisá pantorrilla, en pliegues: va en milímetros, entre 1 y 100.' });
  assert.deepEqual(read({ calfFold: ' ' }), { error: 'Completá al menos una medida.' });
});

test('para comparar quedan solo las medidas que se tomaron alguna vez', () => {
  const session = (values: Record<string, number | null>) => ({ id: '1', measuredOn: '2026-08-01', takenBy: null, values });
  const groups = measuredGroups([session({ tricepsFold: 95, waistGirth: null }), session({ tricepsFold: null, armSpan: 15200 })]);
  assert.deepEqual(groups.map((g) => [g.title, g.sites.map((s) => s.key)]), [['Pliegues', ['tricepsFold']], ['Longitudes', ['armSpan']]]);
});
