import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleLabel } from './roles.ts';

test('muestra los roles en castellano y no expone valores desconocidos', () => {
  assert.equal(roleLabel('OWNER'), 'Administrador');
  assert.equal(roleLabel('ADMIN'), 'Tesorero');
  assert.equal(roleLabel('SUPER_SECRET_ROLE'), 'Sin rol asignado');
});
