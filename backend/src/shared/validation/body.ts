import { z } from 'zod';
import { badRequest } from '../errors/http-error';
import { parseDateOnly } from '../utils/dates';
import { fieldError } from './labels';

/** Mensajes para lo que el esquema no redacta. Sin esto Zod contesta en inglés. */
function defaultMessage(issue: z.core.$ZodRawIssue): string {
  if (issue.input === undefined || issue.input === null || issue.input === '') return 'es obligatorio';
  if (issue.code === 'too_small' && issue.origin === 'number') return `tiene que ser al menos ${issue.minimum}`;
  if (issue.code === 'too_big' && issue.origin === 'number') return `tiene que ser como máximo ${issue.maximum}`;
  if (issue.code === 'too_big' && issue.origin === 'string') return `hasta ${issue.maximum} caracteres`;
  if (issue.code === 'invalid_value') return 'elegí una de las opciones';
  return 'no es válido';
}

/** Valida un body o query con Zod. El error nombra el campo en castellano y nunca repite el valor. */
export function parseWith<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value ?? {}, { error: defaultMessage });
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw badRequest(issue ? fieldError(issue.path, issue.message) : 'Datos inválidos');
}

const emptyToNull = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? null : value;

export const text = (max: number) =>
  z.string().trim().min(1, 'es obligatorio').max(max, `hasta ${max} caracteres`);
export const optionalText = (max: number) => z.preprocess(emptyToNull, text(max).nullish());
export const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'no es válido')
  .transform((value) => value.toLowerCase());
export const optionalEmail = z.preprocess(
  emptyToNull,
  z.string().trim().toLowerCase().max(200).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'no es un email válido').nullish(),
);
/** Centavos enteros. `min` 0 solo para precios de categorías exentas. */
export const cents = (min = 1) =>
  z
    .number()
    .int('no es un importe válido')
    .min(min, min > 0 ? 'tiene que ser mayor que cero' : 'no puede ser negativo')
    .max(1_000_000_000_00, 'es demasiado grande')
    .transform((value) => BigInt(value));
export const dateOnly = z
  .string()
  .refine((value) => {
    try {
      parseDateOnly(value, 'fecha');
      return true;
    } catch {
      return false;
    }
  }, 'no es una fecha válida')
  .transform((value) => parseDateOnly(value, 'fecha'));
export const optionalDate = z.preprocess(emptyToNull, dateOnly.nullish());
