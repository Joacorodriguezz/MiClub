import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, readTrustProxy, stampClientIp } from './clientIp';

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

describe('stampClientIp', () => {
  const stamp = (ip: string | undefined) => {
    const req = { ip, socket: { remoteAddress: undefined }, headers: { [CLIENT_IP_HEADER]: '1.2.3.4' } } as unknown as Request;
    stampClientIp(req, {} as Response, () => undefined);
    return req.headers[CLIENT_IP_HEADER];
  };

  it('borra lo que mande el cliente y deja la IP del pedido', () => {
    expect(stamp('203.0.113.9')).toBe('203.0.113.9');
    expect(stamp(undefined)).toBe('unknown');
  });

  it('IPv6: todas las direcciones de un mismo /64 cuentan como una (quien tiene un /64 tiene 2^64 direcciones)', () => {
    const a = stamp('2001:db8:abcd:12:1111:2222:3333:4444');
    const b = stamp('2001:db8:abcd:12:ffff:0:0:1');
    const c = stamp('2001:DB8:ABCD:12::7');
    expect(a).toBe(b);
    expect(a).toBe(c);
    expect(a).not.toBe(stamp('2001:db8:abcd:13::1'));
  });

  it('IPv4 mapeada en IPv6 es la misma IPv4', () => {
    expect(stamp('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });
});
