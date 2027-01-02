import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heightText, latestText, parseHeight, parseMeasure, weightText } from './measurements.ts';

test('la estatura se entiende en centímetros o en metros, con coma o punto', () => {
  assert.equal(parseHeight('152,5'), 1525);
  assert.equal(parseHeight('152.5'), 1525);
  assert.equal(parseHeight('1,52'), 1520);
  assert.equal(parseHeight(' '), null);
  assert.ok(Number.isNaN(parseHeight('alto')));
});

test('el peso va en kilos y se guarda en gramos', () => {
  assert.equal(parseMeasure('40,3', 1000), 40300);
  assert.equal(weightText(40300), '40,3 kg');
  assert.equal(heightText(1520), '152 cm');
  assert.equal(heightText(null), '');
});

test('lo último de cada dato dice de qué día es', () => {
  const p = { id: '1', firstName: 'Leo', lastName: 'Uno', heightMm: 1510, heightOn: '2026-08-01', weightG: 40300, weightOn: '2026-12-01' };
  const day = (date: string) => date;
  assert.equal(latestText(p, day), 'Última: 151 cm el 2026-08-01, 40,3 kg el 2026-12-01');
  assert.equal(latestText({ ...p, weightOn: '2026-08-01' }, day), 'Última: 151 cm, 40,3 kg, el 2026-08-01');
  assert.equal(latestText({ ...p, weightG: null, weightOn: null }, day), 'Última: 151 cm, el 2026-08-01');
  assert.equal(latestText({ ...p, heightMm: null, heightOn: null, weightG: null, weightOn: null }, day), 'Sin mediciones');
});
