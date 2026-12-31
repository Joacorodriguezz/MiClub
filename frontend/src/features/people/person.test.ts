import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ageText, contactValue, dniText, duesText, seniority, sportsText, yearsBetween } from './person.ts';

test('al dejar de compartir cuenta muestra el contacto propio si falta el de cuenta', () => {
  assert.equal(contactValue(null, '221 555', true), '221 555');
  assert.equal(contactValue('221 444', '221 555', true), '221 444');
  assert.equal(contactValue(null, '221 555', false), null);
});

test('la edad cambia el día del cumpleaños, no antes', () => {
  assert.equal(yearsBetween('2011-06-15', '2026-06-14'), 14);
  assert.equal(yearsBetween('2011-06-15', '2026-06-15'), 15);
  assert.equal(ageText('2011-06-15', '2026-12-31'), '15 años, nació en 2011');
});

test('la antigüedad de quien recién entró no dice cero años', () => {
  assert.equal(seniority('2026-03-01', '2026-12-31'), 'hace menos de un año');
  assert.equal(seniority('2025-03-01', '2026-12-31'), 'hace 1 año');
});

test('el DNI lleva puntos solo si es un número de DNI', () => {
  assert.equal(dniText('40111222'), '40.111.222');
  assert.equal(dniText('AB123'), 'AB123');
});

test('dice disciplina y categoría, y cuando falta alguna', () => {
  assert.equal(sportsText([]), 'Sin disciplina');
  assert.equal(sportsText([{ disciplineName: 'Fútbol', leagueName: 'Regional', category: 'Sexta' }, { disciplineName: 'Vóley', leagueName: 'Metro', category: null }]), 'Fútbol Sexta, Vóley sin categoría');
});

test('el estado de la cuota', () => {
  const dues = (debtCents: number, overdueCents: number, monthsOwed: number) => duesText({ debtCents, overdueCents, monthsOwed, oldestDueDate: null });
  assert.equal(dues(0, 0, 0), 'Al día');
  assert.equal(dues(100, 0, 0), 'Todavía no venció');
  assert.equal(dues(100, 100, 1), 'Debe 1 mes');
  assert.equal(dues(100, 100, 0), 'Tiene deuda vencida');
});
