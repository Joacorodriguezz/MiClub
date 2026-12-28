import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload, type KeyLike } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { readAuthConfig, verifyAccessToken, type AccessTokenConfig } from './accessToken';
import { UnauthorizedError } from './errors';

const ISSUER = 'http://127.0.0.1:3100/api/auth';
const AUDIENCE = 'miclub-api';
const AUTH_USER_ID = '11111111-1111-4111-8111-111111111111';
const KID = 'test-key';

let privateKey: KeyLike;
let otherPrivateKey: KeyLike;
let config: AccessTokenConfig;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  privateKey = pair.privateKey;
  otherPrivateKey = other.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: KID, alg: 'ES256' };
  config = { issuer: ISSUER, audience: AUDIENCE, keys: createLocalJWKSet({ keys: [jwk] }) };
});

type SignOptions = {
  key?: KeyLike | Uint8Array;
  alg?: string;
  issuer?: string;
  audience?: string;
  expiresIn?: string | null;
};

async function sign(claims: JWTPayload, options: SignOptions = {}): Promise<string> {
  const jwt = new SignJWT({ sub: AUTH_USER_ID, ...claims })
    .setProtectedHeader({ alg: options.alg ?? 'ES256', kid: KID })
    .setIssuedAt()
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE);
  if (options.expiresIn !== null) {
    jwt.setExpirationTime(options.expiresIn ?? '1h');
  }
  return jwt.sign(options.key ?? privateKey);
}

/** `alg: none`: un token sin firma que dice ser de cualquiera. */
function unsignedToken(): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${part({ alg: 'none', kid: KID })}.${part({ sub: AUTH_USER_ID, iss: ISSUER, aud: AUDIENCE, exp })}.`;
}

describe('verifyAccessToken', () => {
  it('devuelve solo el id de auth y la sesión, aunque el token traiga email', async () => {
    const sid = '22222222-2222-4222-8222-222222222222';
    const token = await sign({ email: 'persona@example.com', sid });
    await expect(verifyAccessToken(token, config)).resolves.toEqual({ authUserId: AUTH_USER_ID, sessionId: sid });
  });

  it('rechaza un token firmado sin claim exp', async () => {
    const token = await sign({}, { expiresIn: null });
    await expect(verifyAccessToken(token, config)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('rechaza firma, emisor, audiencia, vencimiento, HS256, alg none y un sub que no es UUID', async () => {
    const cases = [
      await sign({}, { expiresIn: '-10s' }),
      await sign({}, { key: otherPrivateKey }),
      await sign({}, { issuer: 'https://otro.example/auth/v1' }),
      await sign({}, { audience: 'authenticated' }),
      await sign({}, { issuer: 'http://127.0.0.1:3100/auth/v1' }),
      // Un token HS256 no se acepta aunque el header traiga el kid correcto.
      await sign({}, { alg: 'HS256', key: new TextEncoder().encode('test-only-secret-de-32-caracteres!') }),
      unsignedToken(),
      await sign({ sub: 'no-es-uuid' }),
    ];

    for (const token of cases) {
      await expect(verifyAccessToken(token, config)).rejects.toBeInstanceOf(UnauthorizedError);
    }
  });
});

describe('readAuthConfig', () => {
  it('exige AUTH_BASE_URL http(s) y claves, y arma el issuer sin barra final', () => {
    expect(readAuthConfig({}, config.keys)).toBeNull();
    expect(readAuthConfig({ AUTH_BASE_URL: 'no-es-url' }, config.keys)).toBeNull();
    // Sin claves no se valida nada: no hay un JWKS remoto por defecto.
    expect(readAuthConfig({ AUTH_BASE_URL: 'http://127.0.0.1:3100' })).toBeNull();
    const read = readAuthConfig({ AUTH_BASE_URL: 'http://127.0.0.1:3100/' }, config.keys);
    expect(read).toEqual({ issuer: ISSUER, audience: AUDIENCE, keys: config.keys });
  });
});
