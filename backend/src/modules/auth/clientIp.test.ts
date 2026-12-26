import { describe, expect, it } from 'vitest';
import { readTrustProxy } from './clientIp';

describe('readTrustProxy', () => {
  it('sin configurar: un proxy salvo en development y test explícitos (NODE_ENV ausente cuenta como producción)', () => {
    expect(readTrustProxy({ NODE_ENV: 'production' })).toBe(1);
    expect(readTrustProxy({})).toBe(1);
    expect(readTrustProxy({ NODE_ENV: 'development' })).toBe(false);
    expect(readTrustProxy({ NODE_ENV: 'test' })).toBe(false);
  });

  it('acepta una cantidad o una lista de IP/CIDR', () => {
    expect(readTrustProxy({ TRUST_PROXY: '2' })).toBe(2);
    expect(readTrustProxy({ TRUST_PROXY: 'false' })).toBe(false);
    expect(readTrustProxy({ TRUST_PROXY: '10.0.0.0/8, loopback' })).toEqual(['10.0.0.0/8', 'loopback']);
  });
});
