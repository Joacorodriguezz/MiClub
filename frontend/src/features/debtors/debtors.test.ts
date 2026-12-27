import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DebtorFamily, FamilyMember } from '../../shared/types/api';
import { collectionNote, debtorQuery, debtorRows } from './debtors.ts';

const ID = '9c0e461e-c404-438f-8e57-9b741eefbec6';
const member = (name: string, overdueCents: number, extra: Partial<FamilyMember> = {}): FamilyMember => ({
  personId: name, name, status: 'ACTIVE', birthYear: 2014, overdueCents, monthsOwed: 1, tira: 'FFPD', enrollments: [], ...extra,
});
const family = (members: FamilyMember[], overdueCents: number, extra: Partial<DebtorFamily> = {}): DebtorFamily => ({
  accountId: 'a', name: 'Familia Acosta', hasPhone: true, debtCents: overdueCents, overdueCents, monthsOwed: 1, noticed: false,
  lastNotice: null, promise: null, accountTira: null, members, ...extra,
});

test('los filtros de la dirección se traducen a la consulta', () => {
  const query = debtorQuery(new URLSearchParams({ buscar: ' acosta ', disciplina: ID, categoria: `${ID}|Sub 12`, nacio: '2014', meses: '2', aviso: 'sin', orden: 'nombre' }));
  assert.deepEqual(Object.fromEntries(query), {
    search: 'acosta', disciplineId: ID, leagueId: ID, category: 'Sub 12', birthYear: '2014', minMonthsOwed: '2', maxMonthsOwed: '2', notice: 'unnoticed', sort: 'name',
  });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ meses: '4', categoria: 'sin' }))), { uncategorized: 'true', minMonthsOwed: '4' });
});

test('una dirección inventada no rompe la consulta', () => {
  const bad = new URLSearchParams({ disciplina: 'x', categoria: 'y', nacio: '12', meses: '9', aviso: 'toString', orden: 'constructor' });
  assert.equal(debtorQuery(bad).size, 0);
});

test('una familia muestra solo a los que deben, por su nombre', () => {
  const rows = debtorRows(family([
    member('Acosta, Ana', 100, { enrollments: [{ id: '1', disciplineName: 'Fútbol', leagueName: 'Liga', category: 'Octava', active: true }, { id: '2', disciplineName: 'Vóley', leagueName: 'Liga', category: null, active: true }, { id: '3', disciplineName: 'Tenis', leagueName: 'Liga', category: null, active: false }] }),
    member('Acosta, Bruno', 50), member('Acosta, Carla', 0),
  ], 150));
  assert.deepEqual(rows.map((r) => [r.name, r.detail, r.amountCents]), [['Ana', 'Fútbol Octava, Vóley', 100], ['Bruno', 'Cuota social', 50]]);
});

test('si debe uno solo, el renglón lleva apellido y nombre', () => {
  assert.deepEqual(debtorRows(family([member('Acosta, Ana', 100), member('Acosta, Bruno', 0)], 100)).map((r) => r.name), ['Acosta, Ana']);
});

test('lo que se cobra a la cuenta entera no se pierde', () => {
  const only = debtorRows(family([member('Ibarra, Tomás', 0), member('Ibarra, Lola', 0)], 300, { accountTira: 'PPDD' }));
  assert.deepEqual(only.map((r) => [r.personId, r.name, r.detail, r.amountCents, r.tira]), [[null, 'Familia Acosta', 'Tomás, Lola', 300, 'PPDD']]);
  const mixed = debtorRows(family([member('Acosta, Ana', 100)], 130));
  assert.deepEqual(mixed.map((r) => [r.name, r.amountCents]), [['Ana', 100], ['De toda la familia', 30]]);
});

test('la nota dice en qué está la cobranza', () => {
  const base = { hasPhone: true, noticed: false, lastNotice: null, promise: null };
  assert.equal(collectionNote(base), '');
  assert.equal(collectionNote({ ...base, hasPhone: false }), 'Sin teléfono');
  assert.equal(collectionNote({ ...base, promise: { promisedOn: '2020-12-20', amountCents: 1, status: 'OVERDUE' } }), 'Prometió pagar el 20/12/2020 y no pagó');
  // Venció una cuota nueva después del aviso: vuelve a estar sin avisar.
  assert.equal(collectionNote({ ...base, lastNotice: { at: '2020-12-20T15:00:00Z', channel: 'WHATSAPP' } }), '');
});
