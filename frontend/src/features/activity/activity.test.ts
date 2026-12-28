import assert from 'node:assert/strict';
import test from 'node:test';
import { describe, type AuditEntry } from './activity.ts';

const entry = (entity: string, action: string, after?: unknown, before?: unknown): AuditEntry =>
  ({ id: '1', at: '2026-12-27T12:00:00Z', by: 'ana@club.test', entity, action, after, before });

test('cada cambio se cuenta en castellano, con el nombre si se sabe', () => {
  assert.equal(describe(entry('discipline', 'create', { name: 'Vóley' })), 'Agregó una disciplina: Vóley');
  assert.equal(describe(entry('billing_period', 'create', { year: 2026, month: 12 })), 'Preparó un mes para cobrar: diciembre 2026');
  assert.equal(describe(entry('charge', 'void')), 'Anuló un cargo');
});

test('una baja o una suspensión no se cuenta como «cambió los datos»', () => {
  const name = { firstName: 'Rita', lastName: 'Sosa' };
  assert.equal(describe(entry('person', 'update', { ...name, status: 'INACTIVE' }, { ...name, status: 'ACTIVE' })), 'Dio de baja a un socio: Sosa, Rita');
  assert.equal(describe(entry('person', 'update', { ...name, status: 'ACTIVE' }, { ...name, status: 'ACTIVE' })), 'Cambió los datos de un socio: Sosa, Rita');
});

test('algo desconocido no muestra códigos', () => {
  assert.equal(describe(entry('new_thing', 'do-it')), 'Hizo un cambio');
  assert.equal(describe(entry('membership_permissions', 'update', ['members.view'])), 'Cambió los permisos de alguien del equipo');
});
