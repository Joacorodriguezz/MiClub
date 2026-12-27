import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../shared/api/client.ts';
import { callWithSession, sameUser } from './session.ts';

function tokens(issued: (string | Error)[]) {
  const calls = { get: 0, forget: 0 };
  return {
    calls,
    source: {
      get: async () => {
        const next = issued[calls.get++];
        if (next instanceof Error) throw next;
        return next ?? 'sin-mas';
      },
      forget: () => { calls.forget++; },
    },
  };
}

test('un 401 (la sesión se cerró en otra pestaña o el token ya no sirve) pide un token nuevo y reintenta una vez', async () => {
  const { source, calls } = tokens(['viejo', 'nuevo']);
  const used: string[] = [];
  const result = await callWithSession(async (token) => {
    used.push(token);
    if (token === 'viejo') throw new ApiError(401, 'Tu sesión venció');
    return 'ok';
  }, source);
  assert.equal(result, 'ok');
  assert.deepEqual(used, ['viejo', 'nuevo']);
  assert.equal(calls.forget, 1);
});

test('si la sesión ya no existe, la renovación falla con 401 y ese error llega a quien llamó (la app vuelve a pedir ingreso)', async () => {
  const gone = new ApiError(401, 'Tu sesión venció. Volvé a ingresar.');
  const { source } = tokens(['viejo', gone]);
  await assert.rejects(() => callWithSession(async () => { throw new ApiError(401, 'x'); }, source), gone);
});

test('un segundo 401 con token nuevo no reintenta otra vez', async () => {
  const { source, calls } = tokens(['a', 'b', 'c']);
  let attempts = 0;
  await assert.rejects(() => callWithSession(async () => { attempts++; throw new ApiError(401, 'x'); }, source), { status: 401 });
  assert.equal(attempts, 2);
  assert.equal(calls.get, 2);
});

test('los demás errores no reintentan ni descartan el token', async () => {
  for (const error of [new ApiError(403, 'x'), new ApiError(500, 'x'), new ApiError(0, 'x'), new Error('x')]) {
    const { source, calls } = tokens(['a', 'b']);
    let attempts = 0;
    await assert.rejects(() => callWithSession(async () => { attempts++; throw error; }, source), error);
    assert.equal(attempts, 1);
    assert.equal(calls.forget, 0);
  }
});

test('si cambió la persona de la sesión (ingresó otra en otra pestaña), la pantalla deja de mostrar a la anterior', () => {
  assert.equal(sameUser({ user: { id: 'u-1' } }, 'u-1'), true);
  assert.equal(sameUser({ user: { id: 'u-1' } }, 'u-2'), false);
  assert.equal(sameUser(null, 'u-1'), false);
  assert.equal(sameUser(undefined, 'u-1'), false);
});
