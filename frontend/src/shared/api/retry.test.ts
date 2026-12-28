import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRetryable } from './retry.ts';

test('un link inválido o vencido (404) y los errores del pedido no se reintentan', () => {
  for (const status of [400, 401, 403, 404, 409, 422]) assert.equal(isRetryable(status), false, String(status));
});

test('sin conexión, tiempo agotado, demasiados pedidos y fallas del servidor sí', () => {
  for (const status of [0, 408, 429, 500, 502, 503]) assert.equal(isRetryable(status), true, String(status));
  assert.equal(isRetryable(undefined), true);
});
