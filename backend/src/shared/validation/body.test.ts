import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseWith, text } from './body';
import { parseUuid } from './ids';

const message = (schema: z.ZodType, value: unknown) => {
  try {
    parseWith(schema, value);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('errores de validación', () => {
  it('nombran el campo como lo conoce la persona, no como se llama en el código', () => {
    const schema = z.object({ holder: text(5), transfers: z.array(z.object({ amountCents: z.number() })).optional() });
    expect(message(schema, { holder: '' })).toBe('Titular: es obligatorio');
    expect(message(schema, {})).toBe('Titular: es obligatorio');
    expect(message(schema, { holder: 'demasiado' })).toBe('Titular: hasta 5 caracteres');
    expect(message(schema, { holder: 'Ana', transfers: [{ amountCents: 1 }, {}] })).toBe('Importe (fila 2): es obligatorio');
    expect(() => parseUuid('x', 'accountId')).toThrow('Cuenta: no es válido');
  });

  it('un campo sin nombre en castellano y los mensajes de fábrica de Zod no se filtran', () => {
    const schema = z.object({ internalThing: z.number().int().min(3).max(9), kind: z.enum(['A', 'B']).optional() });
    expect(message(schema, { internalThing: 'x' })).toBe('Hay un dato que no es válido');
    expect(message(schema, { internalThing: 1 })).toBe('Dato inválido: tiene que ser al menos 3');
    expect(message(schema, { internalThing: 10 })).toBe('Dato inválido: tiene que ser como máximo 9');
    expect(message(schema, { internalThing: 4, kind: 'C' })).toBe('Dato inválido: elegí una de las opciones');
    expect(message(z.object({}).refine(() => false, 'No hay nada para cambiar'), {})).toBe('No hay nada para cambiar');
  });
});
