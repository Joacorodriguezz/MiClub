import { describe, expect, it } from 'vitest';
import { DEV_AUTH_SECRET, readAuthEnv, validateAuthProductionEnv } from './auth';

describe('readAuthEnv', () => {
  const base = { AUTH_BASE_URL: 'http://localhost:3100/', AUTH_DATABASE_URL: 'postgresql://x', BETTER_AUTH_SECRET: 'secreto' };

  it('exige la dirección, la base y el secreto', () => {
    expect(readAuthEnv({})).toBeNull();
    expect(readAuthEnv({ ...base, BETTER_AUTH_SECRET: '' })).toBeNull();
    expect(readAuthEnv({ ...base, AUTH_BASE_URL: 'no-es-url' })).toBeNull();
  });

  it('arma el origen sin barra final y los orígenes de confianza', () => {
    const env = readAuthEnv({ ...base, FRONTEND_URL: 'http://localhost:5180/', CORS_ORIGIN: 'http://127.0.0.1:5180' })!;
    expect(env.baseUrl).toBe('http://localhost:3100');
    expect(env.trustedOrigins).toEqual(['http://localhost:5180', 'http://127.0.0.1:5180']);
    expect(env.sessionHours).toBe(12);
  });
});

describe('validateAuthProductionEnv', () => {
  it('no opina fuera de producción', () => {
    expect(validateAuthProductionEnv({ NODE_ENV: 'development', BETTER_AUTH_SECRET: DEV_AUTH_SECRET })).toBeNull();
  });

  it('en producción rechaza el secreto de desarrollo, el cobro simulado y el outbox', () => {
    const prod = { NODE_ENV: 'production' };
    expect(validateAuthProductionEnv(prod)).toMatch(/BETTER_AUTH_SECRET/);
    expect(validateAuthProductionEnv({ ...prod, BETTER_AUTH_SECRET: DEV_AUTH_SECRET })).toMatch(/desarrollo/);
    expect(validateAuthProductionEnv({ ...prod, BETTER_AUTH_SECRET: 'x'.repeat(40), PAYMENTS_PROVIDER: 'fake' })).toMatch(/fake/);
    expect(validateAuthProductionEnv({ ...prod, BETTER_AUTH_SECRET: 'x'.repeat(40) })).toMatch(/outbox/);
  });
});
