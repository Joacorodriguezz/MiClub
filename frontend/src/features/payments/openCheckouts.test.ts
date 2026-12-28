import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, request } from '../../shared/api/client.ts';
import { connectionNotice, openCheckoutsIn } from './openCheckouts.ts';

test('solo un 409 con la cantidad de cobros abiertos pide confirmar', () => {
  assert.equal(openCheckoutsIn(new ApiError(409, 'Hay 2 cobros abiertos', { openCheckouts: 2 })), 2);
  assert.equal(openCheckoutsIn(new ApiError(409, 'Esa cuenta ya está conectada a otro club')), null);
  assert.equal(openCheckoutsIn(new ApiError(400, 'No', { openCheckouts: 2 })), null);
  assert.equal(openCheckoutsIn(new Error('sin red')), null);
});

test('el error del pedido conserva los datos que manda la API', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Hay un cobro abierto', openCheckouts: 1 }, { status: 409 }));
  await assert.rejects(request('/x'), (error) => openCheckoutsIn(error) === 1 && (error as Error).message === 'Hay un cobro abierto');
});

test('la conexión perdida dice cuántos avisos esperan', () => {
  assert.equal(connectionNotice({ name: 'Mercado Pago', reconnectRequired: true, pendingNotices: 0 }), 'Mercado Pago perdió la conexión. Volvé a conectarlo.');
  assert.equal(connectionNotice({ name: 'Mercado Pago', reconnectRequired: true, pendingNotices: 1 }), 'Mercado Pago perdió la conexión. Volvé a conectarlo. Hay 1 aviso de pago en espera.');
  assert.match(connectionNotice({ name: 'Mercado Pago', reconnectRequired: true, pendingNotices: 3 }) ?? '', /Hay 3 avisos de pago en espera\.$/);
});

test('los avisos de una cuenta anterior se dicen aunque la conexión ande', () => {
  const of = (pendingNotices: number) => connectionNotice({ name: 'Mercado Pago', reconnectRequired: false, pendingNotices });
  assert.equal(of(0), null);
  assert.equal(of(1), 'Hay 1 aviso de pago de la cuenta de Mercado Pago que usabas antes. Para acreditarlo, volvé a conectarla.');
  assert.equal(of(2), 'Hay 2 avisos de pago de la cuenta de Mercado Pago que usabas antes. Para acreditarlos, volvé a conectarla.');
});
