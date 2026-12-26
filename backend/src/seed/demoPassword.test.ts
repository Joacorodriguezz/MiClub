import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readDemoPassword } from './demo';

describe('readDemoPassword', () => {
  it('sin DEMO_PASSWORD el seed no corre y explica cómo generarla', () => {
    expect(() => readDemoPassword({})).toThrow(/local:init/);
    expect(() => readDemoPassword({ DEMO_PASSWORD: '  ' })).toThrow(/DEMO_PASSWORD/);
  });

  it('rechaza una contraseña que no pasa la política', () => {
    expect(() => readDemoPassword({ DEMO_PASSWORD: 'corta' })).toThrow(/no sirve/);
  });

  it('devuelve la contraseña de la variable, sin ningún valor por defecto', () => {
    const value = randomBytes(12).toString('hex');
    expect(readDemoPassword({ DEMO_PASSWORD: value })).toBe(value);
  });
});
