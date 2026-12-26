import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleLabel } from './roles.ts';

test('muestra los roles en castellano y no expone valores desconocidos', () => {
  assert.equal(roleLabel('OWNER'), 'Administrador del club');
  assert.equal(roleLabel('ADMIN'), 'Rol administrativo');
  assert.equal(roleLabel('SUPER_SECRET_ROLE'), 'Sin rol asignado');
});
