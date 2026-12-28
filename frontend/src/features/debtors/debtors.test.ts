import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactState, debtorQuery, firstNames, shortName } from './debtors.ts';

const ID = '9c0e461e-c404-438f-8e57-9b741eefbec6';
test('los filtros de la dirección se traducen a la consulta', () => {
  const query = debtorQuery(new URLSearchParams({ buscar: ' acosta ', disciplina: ID, categoria: `${ID}|Sub 12`, nacio: '2014', meses: '2', aviso: 'sin', orden: 'nombre' }));
  assert.deepEqual(Object.fromEntries(query), {
    search: 'acosta', disciplineId: ID, leagueId: ID, category: 'Sub 12', birthYear: '2014', minMonthsOwed: '2', maxMonthsOwed: '2', notice: 'unnoticed', sort: 'name',
  });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ meses: '0' }))), { maxMonthsOwed: '0' });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ meses: '4', categoria: 'sin' }))), { uncategorized: 'true', minMonthsOwed: '4' });
});

test('una dirección inventada no rompe la consulta', () => {
  const bad = new URLSearchParams({ disciplina: 'x', categoria: 'y', nacio: '12', meses: '9', aviso: 'toString', orden: 'constructor' });
  assert.equal(debtorQuery(bad).size, 0);
});

test('la familia se lista por apellido, con los nombres de todos', () => {
  assert.equal(shortName('Familia Acosta'), 'Acosta');
  assert.equal(shortName('familia de la Fuente'), 'de la Fuente');
  assert.equal(shortName('Acosta, Ana'), 'Acosta, Ana');
  assert.equal(shortName('Familia'), 'Familia');
  assert.equal(firstNames([{ name: 'Acosta, Ana' }, { name: 'Acosta, Juan Cruz' }]), 'Ana, Juan Cruz');
});

test('el contacto dice en qué está la cobranza', () => {
  const base = { hasPhone: true, noticed: false, lastNotice: null, promise: null };
  const promise = { promisedOn: '2020-12-20', amountCents: 1 };
  assert.equal(contactState(base), 'Sin avisar');
  assert.equal(contactState({ ...base, hasPhone: false }), 'Sin teléfono');
  assert.equal(contactState({ ...base, noticed: true, lastNotice: { at: '2020-12-20T15:00:00Z', channel: 'WHATSAPP' } }), 'Avisada 20/12/2020');
  assert.equal(contactState({ ...base, promise: { ...promise, status: 'OVERDUE' } }), 'No cumplió la promesa del 20/12/2020');
  assert.equal(contactState({ ...base, promise: { ...promise, status: 'PENDING' } }), 'Prometió pagar el 20/12/2020');
  // Venció una cuota nueva después del aviso: vuelve a estar sin avisar.
  assert.equal(contactState({ ...base, lastNotice: { at: '2020-12-20T15:00:00Z', channel: 'WHATSAPP' } }), 'Sin avisar');
});
