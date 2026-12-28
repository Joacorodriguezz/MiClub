import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeReturn } from './return.ts';

test('acepta pantallas de la propia app', () => {
  assert.equal(safeReturn('/invitacion'), '/invitacion');
  assert.equal(safeReturn('/socio?volver=1'), '/socio?volver=1');
});

test('descarta direcciones externas o vacías', () => {
  for (const value of [null, '', 'https://otro.example', '//otro.example', '/\\otro.example', 'javascript:alert(1)', 'invitacion']) {
    assert.equal(safeReturn(value), null, String(value));
  }
});
