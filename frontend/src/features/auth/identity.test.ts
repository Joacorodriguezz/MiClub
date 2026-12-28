import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/api/client.ts';
import { fetchAccessToken, signInRequest, signOutRequest } from './identity.ts';

/**
 * La sesión es una cookie HttpOnly que pone el servidor: el JavaScript no guarda ni manda
 * ningún token de sesión. El JWT de 5 minutos se pide con la cookie y vive en memoria.
 */
interface Call { url: string; init: RequestInit }
const calls: Call[] = [];
const realFetch = globalThis.fetch;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function stubFetch(respond: (url: string) => Response) {
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return respond(url);
  }) as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
  // Cualquier uso del almacenamiento del navegador rompe el test: no debe guardarse nada de la sesión.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: new Proxy({}, { get: () => () => { throw new Error('la sesión no puede tocar localStorage'); } }),
  });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

const headersOf = (call: Call) => new Headers(call.init.headers);

test('ingresar manda la cookie solo al propio origen y no lee ni guarda ningún token', async () => {
  stubFetch(() => new Response(JSON.stringify({ token: 'valor-de-sesion', user: { id: 'u' } }), {
    status: 200, headers: { 'set-auth-token': 'valor-de-sesion', 'content-type': 'application/json' },
  }));
  assert.equal(await signInRequest('ana@club.test', 'x'), undefined);
  const [call] = calls;
  assert.equal(call!.url, '/api/auth/sign-in/email');
  assert.equal(call!.init.method, 'POST');
  assert.equal(call!.init.credentials, 'same-origin');
  assert.equal(headersOf(call!).has('authorization'), false);
});

test('el JWT se pide con la cookie, sin Authorization, y 401 es "sin sesión"', async () => {
  stubFetch(() => new Response(JSON.stringify({ token: 'jwt' }), { status: 200 }));
  assert.equal(await fetchAccessToken(), 'jwt');
  assert.equal(calls[0]!.url, '/api/auth/token');
  assert.equal(calls[0]!.init.credentials, 'same-origin');
  assert.equal(headersOf(calls[0]!).has('authorization'), false);

  stubFetch(() => new Response('{}', { status: 401 }));
  await assert.rejects(fetchAccessToken(), (error) => error instanceof ApiError && error.status === 401);
});

test('cerrar sesión no necesita ningún token', async () => {
  stubFetch(() => new Response('{}', { status: 200 }));
  await signOutRequest();
  assert.equal(calls[0]!.url, '/api/auth/sign-out');
  assert.equal(calls[0]!.init.credentials, 'same-origin');
  assert.equal(headersOf(calls[0]!).has('authorization'), false);
});

test('si el servidor no cerró la sesión, salir falla y lo dice', async () => {
  stubFetch(() => new Response('{}', { status: 500 }));
  await assert.rejects(signOutRequest(), (error) => error instanceof ApiError && /No se pudo cerrar la sesión/.test(error.message));
  stubFetch(() => { throw new TypeError('sin red'); });
  await assert.rejects(signOutRequest(), (error) => error instanceof ApiError && error.status === 0);
  // Ya no había sesión: salir está bien igual.
  stubFetch(() => new Response('{}', { status: 401 }));
  await signOutRequest();
});

test('el código de la sesión no usa localStorage ni el header del token de sesión', () => {
  const identity = readFileSync(new URL('./identity.ts', import.meta.url), 'utf8');
  const context = readFileSync(new URL('./AuthContext.tsx', import.meta.url), 'utf8');
  for (const source of [identity, context]) {
    assert.doesNotMatch(source, /set-auth-token/);
    assert.doesNotMatch(source, /storedSession/);
    assert.doesNotMatch(source, /sessionStorage/);
  }
  // `localStorage` solo borra el rastro del token viejo; lo único que se guarda es el club elegido.
  assert.doesNotMatch(identity, /setItem|getItem/);
  assert.deepEqual([...context.matchAll(/localStorage\.setItem\(([A-Z_]+)/g)].map((m) => m[1]), ['CLUB_KEY']);
});
