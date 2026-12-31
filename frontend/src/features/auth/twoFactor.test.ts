import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { ApiError } from '../../shared/api/client.ts';
import { signInRequest } from './identity.ts';
import { appCode, confirmEnrollment, finishSignIn, groupKey, mustRestart, newRecoveryCodes, readTwoFactor, recoveryCode, startEnrollment } from './twoFactor.ts';

const sent: { url: string; body: unknown }[] = [];
const realFetch = globalThis.fetch;
function answer(status: number, body: unknown) {
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}
beforeEach(() => { sent.length = 0; });
afterEach(() => { globalThis.fetch = realFetch; });

const failure = async (run: () => Promise<unknown>) => run().then(() => assert.fail('tenía que fallar'), (e: unknown) => { assert.ok(e instanceof ApiError); return e; });

test('la contraseña sola no alcanza para quien tiene el segundo paso', async () => {
  answer(200, { twoFactorRedirect: true, twoFactorMethods: ['totp'] });
  assert.equal(await signInRequest('ana@club.test', 'x'), 'code');
  answer(200, { token: null, user: { id: 'u' } });
  assert.equal(await signInRequest('ana@club.test', 'x'), 'done');
});

test('se ofrece solo si la API dice que está disponible', async () => {
  answer(200, { user: { twoFactorEnabled: false }, twoFactorAvailable: true });
  assert.deepEqual(await readTwoFactor(), { available: true, enabled: false });
  answer(200, { user: { twoFactorEnabled: true }, twoFactorAvailable: false });
  assert.deepEqual(await readTwoFactor(), { available: false, enabled: true });
  answer(200, { user: {} });
  assert.deepEqual(await readTwoFactor(), { available: false, enabled: false });
  answer(200, null);
  assert.equal((await failure(() => readTwoFactor())).status, 401);
});

test('activar devuelve la clave para copiar y los códigos', async () => {
  answer(200, { totpURI: 'otpauth://totp/MiClub:ana?secret=ABCDEFGHIJ&issuer=MiClub', backupCodes: ['abcde-fghij'] });
  const data = await startEnrollment('x');
  assert.equal(data.key, 'ABCDEFGHIJ');
  assert.equal(groupKey(data.key), 'ABCD EFGH IJ');
  assert.deepEqual(data.codes, ['abcde-fghij']);
});

test('acepta los códigos como la gente los escribe', () => {
  assert.equal(appCode(' 123 456 '), '123456');
  for (const typed of ['aBcde-fgh1J', 'aBcde fgh1J', ' aBcdefgh1J ']) assert.equal(recoveryCode(typed), 'aBcde-fgh1J');
});

test('cada camino del ingreso va a su ruta', async () => {
  answer(200, {});
  await finishSignIn('app', '123 456', true);
  await finishSignIn('recovery', 'abcdefghij', false);
  assert.deepEqual(sent, [
    { url: '/api/auth/two-factor/verify-totp', body: { code: '123456', trustDevice: true } },
    { url: '/api/auth/two-factor/verify-backup-code', body: { code: 'abcde-fghij', trustDevice: false } },
  ]);
});

test('cada error dice qué hacer, y solo algunos obligan a empezar de nuevo', async () => {
  const cases: [number, string | undefined, RegExp, boolean][] = [
    [401, 'INVALID_CODE', /Esperá a que la aplicación muestre el siguiente/, false],
    [401, 'INVALID_BACKUP_CODE', /una sola vez/, false],
    [401, 'INVALID_TWO_FACTOR_COOKIE', /Escribila de nuevo/, true],
    [400, 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE', /Empezá de nuevo/, true],
    [429, 'ACCOUNT_TEMPORARILY_LOCKED', /código de recuperación/, false],
    [429, undefined, /Demasiados intentos/, false],
    [401, 'UNAUTHORIZED', /sesión venció/, false],
    [500, undefined, /Probá de nuevo/, false],
  ];
  for (const [status, code, message, restart] of cases) {
    answer(status, { code, message: 'in English' });
    const error = await failure(() => finishSignIn('app', '123456', false));
    assert.match(error.message, message);
    assert.equal(mustRestart(error), restart, code);
  }
  answer(400, { code: 'INVALID_PASSWORD' });
  assert.match((await failure(() => newRecoveryCodes('x'))).message, /contraseña no es correcta/);
  answer(403, { code: 'TWO_FACTOR_NOT_AVAILABLE' });
  assert.match((await failure(() => confirmEnrollment('123456'))).message, /no está disponible/);
});
