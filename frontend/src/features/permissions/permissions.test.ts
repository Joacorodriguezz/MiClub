import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canDo, sameSet, toggle, type PermissionInfo } from './permissions.ts';

const catalog: PermissionInfo[] = [
  { key: 'members.view', label: 'Ver padrón', description: '', requires: [] },
  { key: 'finance.view', label: 'Ver deudas y pagos', description: '', requires: ['members.view'] },
  { key: 'payments.record', label: 'Cargar pagos', description: '', requires: ['finance.view'] },
  { key: 'club.settings', label: 'Configuración del club', description: '', requires: [] },
];

test('tildar un permiso tilda también lo que necesita', () => {
  assert.deepEqual(toggle([], 'payments.record', true, catalog), ['members.view', 'finance.view', 'payments.record']);
});

test('destildar un permiso saca lo que dependía de él, y nada más', () => {
  const all = ['members.view', 'finance.view', 'payments.record', 'club.settings'];
  assert.deepEqual(toggle(all, 'finance.view', false, catalog), ['members.view', 'club.settings']);
  assert.deepEqual(toggle(all, 'club.settings', false, catalog), ['members.view', 'finance.view', 'payments.record']);
});

test('canDo acepta un permiso o cualquiera de una lista', () => {
  assert.equal(canDo(['finance.view'], 'finance.view'), true);
  assert.equal(canDo(['finance.view'], ['club.settings', 'finance.view']), true);
  assert.equal(canDo([], ['club.settings', 'finance.view']), false);
});

test('sameSet ignora el orden', () => {
  assert.equal(sameSet(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameSet(['a'], ['a', 'b']), false);
});
