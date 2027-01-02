import { describe, expect, it } from 'vitest';
import { type Lineup, lineupProblem, type MatchRules, playedTime } from './lineup';

const football: MatchRules = { minutes: 90, starters: 2, maxSubstitutions: 3, reentry: false };
const basket: MatchRules = { ...football, minutes: 40, maxSubstitutions: null, reentry: true };
const volley: MatchRules = { minutes: null, starters: 6, maxSubstitutions: null, reentry: true };
const lineup = (starters: string[], bench: string[], ...subs: [number | null, string, string][]): Lineup => ({
  players: [...starters.map((personId) => ({ personId, starter: true, manualMinutes: null })), ...bench.map((personId) => ({ personId, starter: false, manualMinutes: null }))],
  substitutions: subs.map(([minute, outPersonId, inPersonId]) => ({ minute, outPersonId, inPersonId })),
});
const minutes = (rules: MatchRules, l: Lineup) => Object.fromEntries(playedTime(rules, l).map((p) => [p.personId, p.minutes]));
const problem = (rules: MatchRules, l: Lineup) => lineupProblem(rules, l, (id) => id);

describe('minutos jugados', () => {
  it('salen de los cambios, aunque se carguen desordenados', () => {
    const l = lineup(['a', 'b'], ['c', 'd', 'e'], [80, 'c', 'd'], [30, 'a', 'c']);
    expect(problem(football, l)).toBeNull();
    expect(minutes(football, l)).toEqual({ a: 30, b: 90, c: 50, d: 10, e: 0 });
    expect(playedTime(football, l).filter((p) => !p.played).map((p) => p.personId)).toEqual(['e']);
  });

  it('con reingreso suma los tramos', () => {
    const l = lineup(['a'], ['b'], [10, 'a', 'b'], [25, 'b', 'a']);
    expect(problem(basket, l)).toBeNull();
    expect(minutes(basket, l)).toEqual({ a: 25, b: 15 });
  });

  it('la corrección a mano gana, y cero quiere decir que no jugó', () => {
    const l = lineup(['a', 'b'], []);
    l.players[0]!.manualMinutes = 72;
    l.players[1]!.manualMinutes = 0;
    expect(playedTime(football, l)).toEqual([{ personId: 'a', played: true, minutes: 72 }, { personId: 'b', played: false, minutes: 0 }]);
  });

  it('en una disciplina sin tiempo dice quién jugó, sin inventar minutos', () => {
    const l = lineup(['a'], ['b', 'c'], [null, 'a', 'b']);
    expect(problem(volley, l)).toBeNull();
    expect(playedTime(volley, l)).toEqual([
      { personId: 'a', played: true, minutes: null }, { personId: 'b', played: true, minutes: null }, { personId: 'c', played: false, minutes: null },
    ]);
  });
});

describe('formaciones imposibles', () => {
  it.each<[string, MatchRules, Lineup]>([
    ['x no estaba en la cancha en el minuto 20', football, lineup(['a'], ['x', 'c'], [20, 'x', 'c'])],
    ['b ya estaba en la cancha en el minuto 20', football, lineup(['a', 'b'], [], [20, 'a', 'b'])],
    ['a ya había salido y no puede volver a entrar', football, lineup(['a'], ['b'], [20, 'a', 'b'], [30, 'b', 'a'])],
    ['El partido dura 90 minutos y hay un cambio en el 91', football, lineup(['a'], ['b'], [91, 'a', 'b'])],
    ['Falta el minuto de un cambio', football, lineup(['a'], ['b'], [null, 'a', 'b'])],
    ['Son 2 titulares como máximo y hay 3', football, lineup(['a', 'b', 'c'], [])],
    ['Se permiten 3 cambios como máximo', football, lineup(['a', 'b'], ['c', 'd', 'e', 'f'], [1, 'a', 'c'], [2, 'b', 'd'], [3, 'c', 'e'], [4, 'd', 'f'])],
    ['Hay un jugador repetido', football, lineup(['a'], ['a'])],
    ['Hay un cambio con alguien que no está en la lista del partido', football, lineup(['a'], [], [5, 'a', 'z'])],
  ])('%s', (message, rules, l) => expect(problem(rules, l)).toBe(message));
});
