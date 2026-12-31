import { describe, expect, it } from 'vitest';
import { operationOf } from './requestLimit';

describe('operationOf', () => {
  it('reconoce las operaciones y junta los parámetros', () => {
    for (const path of ['/sign-in/email', '/request-password-reset', '/reset-password', '/two-factor/verify-totp', '/token', '/get-session']) {
      expect(operationOf(path)).toBe(path);
      expect(operationOf(`${path}/`)).toBe(path);
    }
    expect(operationOf('/reset-password/abc')).toBe('/reset-password/:token');
    expect(operationOf('/reset-password/otro-token')).toBe('/reset-password/:token');
  });

  it('todo lo demás es «otra», sin importar qué invente el cliente', () => {
    for (const path of ['', '/', '/inventada', '/two-factor/inventada', '/sign-in/x', '/token/x', '/TOKEN', '/reset-password/a/b', '/__proto__', `/${'a'.repeat(500)}`]) {
      expect(operationOf(path), path).toBe('otra');
    }
  });
});
