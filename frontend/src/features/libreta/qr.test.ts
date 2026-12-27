import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardPayload, qrPath } from './qr.ts';

const CODE = '44b2f55a-94c9-4ce5-9049-9bd01da503a0';

test('el QR lleva solo el código, sin nada que se pueda leer', () => {
  assert.equal(cardPayload(CODE), '44B2F55A94C94CE590499BD01DA503A0');
});

test('el dibujo tiene los tres ojos del QR y cambia con el código', () => {
  const { size, path } = qrPath(CODE);
  assert.equal(size, 25);
  for (const corner of ['M0 0h', `M${size - 1} 0h`, `M0 ${size - 1}h`]) assert.ok(path.includes(corner), corner);
  assert.notEqual(path, qrPath(CODE.replace('4', '5')).path);
});
