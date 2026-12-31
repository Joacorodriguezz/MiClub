import { ApiError } from '../../shared/api/client.ts';
import { call, TOO_MANY } from './identity.ts';

/** Ingreso en dos pasos: la contraseña y un código que cambia cada 30 segundos. Siempre opcional. */
export interface TwoFactorStatus { /** Se puede activar en este entorno. */ available: boolean; enabled: boolean }
export type CodeKind = 'app' | 'recovery';
export interface Enrollment { uri: string; key: string; codes: string[] }

const EXPIRED = 'Tu sesión venció. Volvé a ingresar.';
const MESSAGES: Record<string, string> = {
  // La API no distingue un código vencido de uno repetido: el mensaje sirve para los dos.
  INVALID_CODE: 'Ese código no sirve: está mal escrito, venció o ya lo usaste. Esperá a que la aplicación muestre el siguiente y escribí ese. Si sigue fallando, revisá que la hora del teléfono esté en automático.',
  INVALID_BACKUP_CODE: 'Ese código de recuperación no está en tu lista o ya lo usaste. Cada uno sirve una sola vez: probá con otro.',
  INVALID_TWO_FACTOR_COOKIE: 'Pasó mucho tiempo desde que pusiste la contraseña. Escribila de nuevo.',
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: 'Fueron varios códigos equivocados. Empezá de nuevo con tu contraseña.',
  ACCOUNT_TEMPORARILY_LOCKED: 'Demasiados intentos. Esperá un rato (hasta una hora) y probá de nuevo. Al ingresar también sirve un código de recuperación.',
  INVALID_PASSWORD: 'La contraseña no es correcta.',
  TWO_FACTOR_NOT_AVAILABLE: 'El ingreso en dos pasos todavía no está disponible.',
};
/** El segundo paso ya no sirve: hay que volver a poner la contraseña. */
const RESTART = new Set(['INVALID_TWO_FACTOR_COOKIE', 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE']);
export const mustRestart = (error: unknown) => error instanceof ApiError && error.details.restart === true;

async function post(path: string, body: object): Promise<Record<string, unknown>> {
  const response = await call(`/two-factor/${path}`, { method: 'POST', body: JSON.stringify(body) });
  const data = ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (response.ok) return data;
  const code = typeof data.code === 'string' ? data.code : '';
  const message = MESSAGES[code]
    ?? (response.status === 429 ? TOO_MANY : response.status === 401 ? EXPIRED : 'No se pudo completar. Probá de nuevo.');
  throw new ApiError(response.status, message, RESTART.has(code) ? { restart: true } : {});
}

export async function readTwoFactor(signal?: AbortSignal): Promise<TwoFactorStatus> {
  const response = await call('/get-session', { signal });
  if (!response.ok) throw new ApiError(response.status, 'No pudimos leer tu cuenta. Probá de nuevo.');
  const body = (await response.json().catch(() => null)) as { twoFactorAvailable?: unknown; user?: { twoFactorEnabled?: unknown } } | null;
  if (!body?.user) throw new ApiError(401, EXPIRED);
  return { available: body.twoFactorAvailable === true, enabled: body.user.twoFactorEnabled === true };
}

/** La clave, en grupos de cuatro para copiarla a mano. */
export const groupKey = (key: string) => key.replace(/.{4}(?=.)/g, '$& ');

/** Pide la clave y los códigos de recuperación. Todavía no activa nada: falta `confirmEnrollment`. */
export async function startEnrollment(password: string): Promise<Enrollment> {
  const { totpURI, backupCodes } = await post('enable', { password });
  const uri = String(totpURI);
  return { uri, key: new URL(uri).searchParams.get('secret') ?? '', codes: backupCodes as string[] };
}

/** Los códigos de la aplicación se suelen mostrar con un espacio en el medio. */
export const appCode = (typed: string) => typed.replace(/\D/g, '');
/** «abcde fghij» y «abcdefghij» son «abcde-fghij». Las mayúsculas importan. */
export const recoveryCode = (typed: string) => typed.replace(/[^A-Za-z0-9]/g, '').replace(/^(.{5})(.+)$/, '$1-$2');

export const confirmEnrollment = (code: string) => post('verify-totp', { code: appCode(code) });
export const newRecoveryCodes = async (password: string) => (await post('generate-backup-codes', { password })).backupCodes as string[];
export const disableTwoFactor = (password: string) => post('disable', { password });

/** Segundo paso del ingreso. El servidor pone la cookie de sesión. */
export const finishSignIn = (kind: CodeKind, typed: string, trustDevice: boolean) => (kind === 'app'
  ? post('verify-totp', { code: appCode(typed), trustDevice })
  : post('verify-backup-code', { code: recoveryCode(typed), trustDevice }));
