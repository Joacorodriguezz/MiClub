import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dniEndingOf, whoIs } from './sameName.ts';

test('solo agrega datos cuando el nombre se repite', () => {
  assert.equal(whoIs({ sharedName: false, phone: '221 555-0101', dniEnding: '222' }), '');
  assert.equal(whoIs({ sharedName: true, phone: '221 555-0101', dniEnding: '222' }), 'Tel. 221 555-0101, DNI terminado en 222');
  assert.equal(whoIs({ sharedName: true, phone: null, dniEnding: '222' }), 'DNI terminado en 222');
  assert.match(whoIs({ sharedName: true, phone: null, dniEnding: null }), /otra cuenta con este nombre/);
});

test('del DNI usa solo el final, del primer socio que lo tenga', () => {
  assert.equal(dniEndingOf([{ dni: null }, { dni: '27111222' }]), '222');
  assert.equal(dniEndingOf([]), null);
});
