import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createCrypto } from './crypto';

describe('crypto', () => {
  const crypto = createCrypto(randomBytes(32).toString('base64'))!;

  it('sin clave no hay cifrado, y una clave corta corta el arranque', () => {
    expect(createCrypto(undefined)).toBeNull();
    expect(() => createCrypto('corta')).toThrow('APP_ENCRYPTION_KEY');
  });
  it('descifra solo con el contexto del mismo club', () => {
    const sealed = crypto.encrypt('token-secreto', 'club-a');
    expect(sealed).not.toContain('token-secreto');
    expect(crypto.decrypt(sealed, 'club-a')).toBe('token-secreto');
    expect(() => crypto.decrypt(sealed, 'club-b')).toThrow();
  });
  it('rechaza tokens alterados o de otro propósito', () => {
    const token = crypto.sign('pay', 'abc');
    expect(crypto.verify('pay', token)).toBe('abc');
    expect(crypto.verify('oauth', token)).toBeNull();
    expect(crypto.verify('pay', `x${token}`)).toBeNull();
    expect(crypto.verify('pay', 'basura')).toBeNull();
  });
});
