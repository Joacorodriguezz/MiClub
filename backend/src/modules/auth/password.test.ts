import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { passwordProblem } from './password';

describe('passwordProblem', () => {
  it('acepta una contraseña larga y común', () => {
    expect(passwordProblem(randomBytes(12).toString('hex'))).toBeNull();
  });

  it('rechaza lo corto, lo largo, lo trivial y el propio email', () => {
    expect(passwordProblem('corta')).toMatch(/al menos 10/);
    expect(passwordProblem('x'.repeat(129))).toMatch(/hasta 128/);
    expect(passwordProblem('password123')).toMatch(/fácil/);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/fácil/);
    expect(passwordProblem('persona@club.test', 'Persona@club.test')).toMatch(/email/);
    expect(passwordProblem(undefined)).toMatch(/Elegí/);
  });
});
