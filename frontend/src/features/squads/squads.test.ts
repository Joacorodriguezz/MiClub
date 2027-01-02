import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ageOn, byLeague, choose, squadPath, type Squad } from './squads.ts';

const squad = (leagueId: string, category: string | null): Squad => ({ leagueId, category, leagueName: 'LAF', disciplineId: 'd', disciplineName: 'Fútbol', players: 1 });

test('la edad cambia el día del cumpleaños', () => {
  assert.equal(ageOn('2014-05-05', '2027-05-04'), 12);
  assert.equal(ageOn('2014-05-05', '2027-05-05'), 13);
});

test('toda la liga reemplaza a sus categorías, y no toca las de otra liga', () => {
  const some = choose(choose([], squad('a', 'Sub 13'), true), squad('b', 'Sub 13'), true);
  const all = choose(some, squad('a', null), true);
  assert.deepEqual(all, [{ leagueId: 'b', category: 'Sub 13' }, { leagueId: 'a', category: null }]);
  assert.deepEqual(choose(all, squad('a', null), false), [{ leagueId: 'b', category: 'Sub 13' }]);
});

test('lo asignado que ya no está esta temporada se sigue viendo, para poder quitarlo', () => {
  const leagues = byLeague([squad('a', 'Sub 13'), squad('a', null)], [{ leagueId: 'a', category: 'sub 13' }, { leagueId: 'a', category: 'Séptima' }, { leagueId: 'z', category: 'Mini' }]);
  assert.deepEqual(leagues.map((l) => l.categories), [['Sub 13', 'Séptima'], ['Mini']]);
});

test('la dirección del plantel lleva la categoría escapada', () => {
  assert.equal(squadPath(squad('a', 'Sub 13 & más')), '/planteles/a?categoria=Sub%2013%20%26%20m%C3%A1s');
  assert.equal(squadPath(squad('a', null)), '/planteles/a');
});
