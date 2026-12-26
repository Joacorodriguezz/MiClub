import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isFresh, readClaims } from './token.ts';

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('lee quién es y cuándo vence, sin validar la firma', () => {
  const token = `${encode({ alg: 'ES256' })}.${encode({ sub: 'u-1', email: 'a@b.test', exp: 2_000_000_000 })}.firma`;
  assert.deepEqual(readClaims(token), { sub: 'u-1', email: 'a@b.test', exp: 2_000_000_000 });
});

test('un texto que no es un JWT no se interpreta', () => {
  assert.equal(readClaims('basura'), null);
  assert.equal(readClaims(`${encode({})}.${encode({ nada: true })}.x`), null);
  assert.equal(readClaims(`${encode({})}.%%%.x`), null);
});

test('se renueva 30 segundos antes de vencer', () => {
  const exp = 1_000;
  assert.equal(isFresh(exp, (exp - 60) * 1000), true);
  assert.equal(isFresh(exp, (exp - 29) * 1000), false);
  assert.equal(isFresh(exp, (exp + 1) * 1000), false);
});
