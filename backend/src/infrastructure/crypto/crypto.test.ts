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
  it('durante una rotación abre y verifica lo de la clave anterior, y escribe solo con la nueva', () => {
    const [oldKey, newKey] = [randomBytes(32).toString('base64'), randomBytes(32).toString('base64')];
    const old = createCrypto(oldKey)!;
    const rotating = createCrypto(newKey, oldKey)!;
    const fresh = createCrypto(newKey, '')!;
    const sealed = old.encrypt('token', 'club-a');
    expect(rotating.decrypt(sealed, 'club-a')).toBe('token');
    expect(rotating.verify('pay', old.sign('pay', 'abc'))).toBe('abc');
    expect(() => rotating.decrypt(sealed, 'club-b')).toThrow();

    const moved = rotating.reseal(sealed, 'club-a');
    expect(fresh.decrypt(moved, 'club-a')).toBe('token');
    expect(rotating.reseal(moved, 'club-a')).toBe(moved);
    expect(fresh.verify('pay', rotating.sign('pay', 'abc'))).toBe('abc');
    // Retirada la anterior, lo que quedó con ella no se abre.
    expect(() => fresh.decrypt(sealed, 'club-a')).toThrow();
    expect(fresh.verify('pay', old.sign('pay', 'abc'))).toBeNull();
    expect(() => createCrypto(newKey, 'corta')).toThrow('APP_ENCRYPTION_KEY_PREVIOUS');
  });
  it('rechaza tokens alterados o de otro propósito', () => {
    const token = crypto.sign('pay', 'abc');
    expect(crypto.verify('pay', token)).toBe('abc');
    expect(crypto.verify('oauth', token)).toBeNull();
    expect(crypto.verify('pay', `x${token}`)).toBeNull();
    expect(crypto.verify('pay', 'basura')).toBeNull();
  });
});
