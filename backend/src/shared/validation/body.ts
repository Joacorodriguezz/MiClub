import { z } from 'zod';
import { badRequest } from '../errors/http-error';
import { parseDateOnly } from '../utils/dates';

/** Valida un body o query con Zod. El error nombra el campo y nunca repite el valor. */
export function parseWith<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join('.');
  throw badRequest(field ? `${field}: ${issue?.message}` : (issue?.message ?? 'Datos inválidos'));
}

const emptyToNull = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? null : value;

export const text = (max: number) =>
  z.string('tiene que ser un texto').trim().min(1, 'es obligatorio').max(max, `hasta ${max} caracteres`);
export const optionalText = (max: number) => z.preprocess(emptyToNull, text(max).nullish());
export const uuid = z
  .string('tiene que ser un UUID')
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'tiene que ser un UUID')
  .transform((value) => value.toLowerCase());
export const optionalEmail = z.preprocess(
  emptyToNull,
  z.string().trim().toLowerCase().max(200).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'no es un email válido').nullish(),
);
/** Centavos enteros. `min` 0 solo para precios de categorías exentas. */
export const cents = (min = 1) =>
  z
    .number('tiene que ser un número entero, en centavos')
    .int('tiene que ser un número entero, en centavos')
    .min(min, `tiene que ser al menos ${min}`)
    .max(1_000_000_000_00, 'es demasiado grande')
    .transform((value) => BigInt(value));
export const dateOnly = z
  .string('tiene que ser una fecha YYYY-MM-DD')
  .refine((value) => {
    try {
      parseDateOnly(value, 'fecha');
      return true;
    } catch {
      return false;
    }
  }, 'tiene que ser una fecha YYYY-MM-DD válida')
  .transform((value) => parseDateOnly(value, 'fecha'));
export const optionalDate = z.preprocess(emptyToNull, dateOnly.nullish());
