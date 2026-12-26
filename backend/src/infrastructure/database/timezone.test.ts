import { describe, expect, it } from 'vitest';
import { isUtcTimeZone, timezoneProblem } from './timezone';

describe('zona horaria de la sesión de la base', () => {
  it('acepta UTC en sus nombres habituales', () => {
    for (const name of ['UTC', 'Etc/UTC', 'etc/utc', 'Zulu']) expect(isUtcTimeZone(name), name).toBe(true);
    expect(timezoneProblem('UTC')).toBeNull();
  });

  it('rechaza cualquier otra zona, incluida la de Argentina, con un mensaje que dice qué hacer', () => {
    for (const name of ['America/Argentina/Buenos_Aires', 'Europe/London', 'GMT-3', '']) {
      expect(isUtcTimeZone(name), name).toBe(false);
    }
    expect(timezoneProblem('America/Argentina/Buenos_Aires')).toMatch(/tiene que ser UTC.*ALTER DATABASE/);
  });
});
