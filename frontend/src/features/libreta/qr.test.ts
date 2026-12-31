import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardUrl } from './cardUrl.ts';
import { qrPath } from './qr.ts';

const CODE = '44b2f55a-94c9-4ce5-9049-9bd01da503a0';

const url = cardUrl('https://miclub.example', CODE);

test('el QR abre una dirección de la app con el código y nada más', () => {
  assert.equal(url, 'https://miclub.example/c/44b2f55a94c94ce590499bd01da503a0');
});

test('el dibujo tiene los tres ojos del QR y cambia con el código', () => {
  const { size, path } = qrPath(url);
  assert.ok(size >= 29 && size <= 41, String(size));
  for (const corner of ['M0 0h', `M${size - 1} 0h`, `M0 ${size - 1}h`]) assert.ok(path.includes(corner), corner);
  assert.notEqual(path, qrPath(url.replace('44b', '54b')).path);
});
