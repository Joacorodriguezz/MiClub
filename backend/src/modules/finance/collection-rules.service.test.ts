import { describe, expect, it } from 'vitest';
import { serializeRules } from './collection-rules.service';

describe('regla de carga de transferencias', () => {
  it('queda apagada cuando el club todavía no tiene reglas', () => {
    expect(serializeRules(null).transfersEnabled).toBe(false);
  });
});
