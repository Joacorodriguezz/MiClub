import { describe, expect, it } from 'vitest';
import { assertNotProduction } from '../seed/demo';
import { validateAuthProductionEnv } from './auth';
import { assertPaymentsAllowed, isDemoMode } from './demoMode';
import { isProductionLike } from './environment';

const demo = {
  NODE_ENV: 'staging',
  MAIL_TRANSPORT: 'outbox',
  PAYMENTS_PROVIDER: 'fake',
  BETTER_AUTH_SECRET: 'x'.repeat(48),
};

describe('modo demo', () => {
  it('staging con outbox y cobro simulado arranca y puede cargar los datos inventados', () => {
    expect(isDemoMode(demo)).toBe(true);
    expect(validateAuthProductionEnv(demo)).toBeNull();
    expect(() => assertNotProduction(demo)).not.toThrow();
  });

  it('sigue contando como producciÃ³n y exige un secreto fuerte', () => {
    expect(isProductionLike(demo)).toBe(true);
    expect(validateAuthProductionEnv({ ...demo, BETTER_AUTH_SECRET: 'corto' })).toMatch(/BETTER_AUTH_SECRET/);
    expect(validateAuthProductionEnv({ ...demo, BETTER_AUTH_SECRET: '' })).toMatch(/BETTER_AUTH_SECRET/);
  });

  it.each([
    ['production', { NODE_ENV: 'production' }],
    ['sin NODE_ENV', { NODE_ENV: undefined }],
    ['mal escrito', { NODE_ENV: 'stagin' }],
  ])('%s nunca arranca con outbox ni con pagos simulados', (_name, override) => {
    const both = { ...demo, ...override };
    for (const env of [both, { ...both, PAYMENTS_PROVIDER: undefined }, { ...both, MAIL_TRANSPORT: 'smtp' }]) {
      expect(isDemoMode(env)).toBe(false);
      expect(validateAuthProductionEnv(env)).not.toBeNull();
      expect(() => assertNotProduction(env)).toThrow();
    }
    expect(validateAuthProductionEnv(both)).toMatch(/PAYMENTS_PROVIDER=fake/);
    expect(validateAuthProductionEnv({ ...both, PAYMENTS_PROVIDER: undefined })).toMatch(/MAIL_TRANSPORT=outbox/);
  });

  it('staging a medias no es demo: hacen falta outbox y cobro simulado juntos', () => {
    expect(validateAuthProductionEnv({ ...demo, PAYMENTS_PROVIDER: undefined })).toMatch(/outbox/);
    expect(validateAuthProductionEnv({ ...demo, MAIL_TRANSPORT: undefined })).toMatch(/PAYMENTS_PROVIDER=fake/);
    expect(() => assertNotProduction({ ...demo, MAIL_TRANSPORT: undefined })).toThrow();
  });

  it('los jobs tampoco corren con cobro simulado en producción', () => {
    expect(() => assertPaymentsAllowed({ ...demo, NODE_ENV: 'production' })).toThrow(/PAYMENTS_PROVIDER/);
    expect(() => assertPaymentsAllowed(demo)).not.toThrow();
    expect(() => assertPaymentsAllowed({ NODE_ENV: 'development', PAYMENTS_PROVIDER: 'fake' })).not.toThrow();
  });
});
