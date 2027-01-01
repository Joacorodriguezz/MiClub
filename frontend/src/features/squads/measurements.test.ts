import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heightText, parseHeight, parseMeasure, weightText } from './measurements.ts';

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
