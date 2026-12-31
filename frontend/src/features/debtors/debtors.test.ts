import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactState, debtorLabel, debtorQuery, shortName } from './debtors.ts';

const ID = '9c0e461e-c404-438f-8e57-9b741eefbec6';
test('los filtros de la dirección se traducen a la consulta', () => {
  const query = debtorQuery(new URLSearchParams({ buscar: ' acosta ', disciplina: ID, liga: ID, categoria: 'Sub 12', tipo: ID, situacion: 'ACTIVE', nacio: '2014', meses: '2', aviso: 'sin', orden: 'nombre' }));
  assert.deepEqual(Object.fromEntries(query), {
    search: 'acosta', disciplineId: ID, leagueId: ID, category: 'Sub 12', categoryId: ID, memberStatus: 'ACTIVE', birthYear: '2014', minMonthsOwed: '2', maxMonthsOwed: '2', notice: 'unnoticed', sort: 'name',
  });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ meses: '0' }))), { maxMonthsOwed: '0' });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ meses: '4', categoria: '-' }))), { uncategorized: 'true', minMonthsOwed: '4' });
  assert.deepEqual(Object.fromEntries(debtorQuery(new URLSearchParams({ disciplina: '-', categoria: 'Sub 12' }))), { withoutDiscipline: 'true' });
});

test('de entrada van primero los que deben más meses; por monto hay que pedirlo', () => {
  assert.equal(debtorQuery(new URLSearchParams({ orden: 'meses' })).size, 0);
  assert.equal(debtorQuery(new URLSearchParams({ orden: 'deuda' })).get('sort'), 'debt');
});

test('una dirección inventada no rompe la consulta', () => {
  const bad = new URLSearchParams({ disciplina: 'x', liga: 'y', tipo: 'z', situacion: 'toString', nacio: '12', meses: '9', aviso: 'toString', orden: 'constructor' });
  assert.equal(debtorQuery(bad).size, 0);
});

test('un socio se lista con su nombre; quienes comparten cuenta, una vez y con los nombres de todos', () => {
  const futbol = { id: 'e', disciplineName: 'Fútbol', leagueName: 'Liga', category: 'Sub 12', active: true };
  const member = { personId: 'p', name: 'Acosta, Ana', status: 'ACTIVE' as const, birthYear: null, overdueCents: 1, monthsOwed: 1, tira: '', enrollments: [futbol] };
  const other = { ...member, name: 'Acosta, Juan Cruz', overdueCents: 0 };
  assert.deepEqual(debtorLabel({ name: 'Familia Acosta', members: [member] }), { name: 'Acosta, Ana', names: '', sports: 'Fútbol Sub 12' });
  assert.deepEqual(debtorLabel({ name: 'Familia Acosta', members: [member, other] }), { name: 'Acosta', names: 'Ana, Juan Cruz', sports: 'Fútbol Sub 12' });
  const both = [{ ...futbol, category: 'Sub 14' }, { ...futbol, disciplineName: 'Vóley', category: null }];
  assert.equal(debtorLabel({ name: 'x', members: [member, { ...other, enrollments: both }] }).sports, 'Fútbol Sub 12 y Sub 14. Vóley');
  // De baja y sin deuda: el que queda está solo.
  assert.equal(debtorLabel({ name: 'Familia Acosta', members: [member, { ...other, status: 'INACTIVE' }] }).name, 'Acosta, Ana');
  // De baja y con deuda: figura, y se dice.
  const gone = { ...member, status: 'INACTIVE' as const, enrollments: [] };
  assert.deepEqual(debtorLabel({ name: 'Acosta, Ana', members: [gone] }), { name: 'Acosta, Ana', names: 'De baja', sports: '' });
  assert.equal(debtorLabel({ name: 'Familia Acosta', members: [gone, other] }).names, 'Ana (de baja), Juan Cruz');
  assert.equal(debtorLabel({ name: 'x', members: [{ ...member, enrollments: [{ ...futbol, active: false }] }] }).sports, 'Sin disciplina');
  assert.equal(shortName('Familia Acosta'), 'Acosta');
  assert.equal(shortName('familia de la Fuente'), 'de la Fuente');
  assert.equal(shortName('Acosta, Ana'), 'Acosta, Ana');
  assert.equal(shortName('Familia'), 'Familia');
});

test('el contacto dice en qué está la cobranza', () => {
  const base = { hasPhone: true, noticed: false, lastNotice: null, promise: null };
  const promise = { promisedOn: '2020-12-20', amountCents: 1 };
  assert.equal(contactState(base), 'Sin avisar');
  assert.equal(contactState({ ...base, hasPhone: false }), 'Sin teléfono');
  assert.equal(contactState({ ...base, noticed: true, lastNotice: { at: '2020-12-20T15:00:00Z', channel: 'WHATSAPP' } }), 'Aviso del 20/12/2020');
  assert.equal(contactState({ ...base, promise: { ...promise, status: 'OVERDUE' } }), 'No cumplió la promesa del 20/12/2020');
  assert.equal(contactState({ ...base, promise: { ...promise, status: 'PENDING' } }), 'Prometió pagar el 20/12/2020');
  // Venció una cuota nueva después del aviso: vuelve a estar sin avisar.
  assert.equal(contactState({ ...base, lastNotice: { at: '2020-12-20T15:00:00Z', channel: 'WHATSAPP' } }), 'Sin avisar');
});
