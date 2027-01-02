import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canEnter, numberOrNull, onField, resultText, type LineupPlayer } from './matches.ts';

const player = (personId: string, starter: boolean): LineupPlayer => ({ personId, starter, firstName: '', lastName: personId, manualMinutes: null, played: starter, playedMinutes: null });
const players = [player('a', true), player('b', true), player('c', false), player('d', false)];
const substitutions = [{ minute: 10, outPersonId: 'a', inPersonId: 'c' }];

test('en el próximo cambio sale quien está en la cancha y entra quien puede', () => {
  assert.deepEqual([...onField({ players, substitutions })].sort(), ['b', 'c']);
  assert.deepEqual(canEnter({ players, substitutions, reentry: false }), ['d']);
  assert.deepEqual(canEnter({ players, substitutions, reentry: true }), ['a', 'd']);
});

test('el resultado se lee, y si falta dice por qué', () => {
  const on = (ownScore: number | null, opponentScore: number | null, playedOn = '2027-05-01') => resultText({ ownScore, opponentScore, playedOn }, '2027-05-02');
  assert.equal(on(2, 1), 'Ganó 2 a 1');
  assert.equal(on(0, 3), 'Perdió 0 a 3');
  assert.equal(on(0, 0), 'Empató 0 a 0');
  assert.equal(on(null, null), 'Sin resultado');
  assert.equal(on(null, null, '2027-06-01'), 'Por jugar');
});

test('cero no es lo mismo que vacío', () => {
  assert.equal(numberOrNull('0'), 0);
  assert.equal(numberOrNull(' '), null);
});
