import { createHash } from 'node:crypto';
import { APIError, getSessionFromCtx } from 'better-auth/api';

/**
 * Lo que se decide ANTES de que el plugin `twoFactor` mire un código o una contraseña, y lo que se
 * devuelve después. Los topes de la librería miran primero y cuentan después: con pedidos en paralelo
 * se saltean. Estos cuentan antes, en la base y de forma atómica (`auth.hit_attempt`), por cuenta.
 */
export interface TwoFactorGuardDeps {
  /** ¿Se puede activar el segundo factor? (`AUTH_TWO_FACTOR_ENABLED`). Exigirlo a quien ya lo tiene no depende de esto. */
  enrollment: boolean;
  /** Cuenta un intento. false = se pasó del tope. */
  hit(key: string, windowSeconds: number, max: number): Promise<boolean>;
  /** Devuelve un intento que salió bien. */
  refund(key: string, windowSeconds: number): Promise<void>;
  /** Segundos que le quedan a la ventana de un contador, para el `Retry-After`. */
  retryAfter(key: string, windowSeconds: number): Promise<number>;
  /** Borra un contador (libera un código que no llegó a usarse). */
  forget(key: string): Promise<void>;
}

/**
 * Intentos fallidos (códigos de los dos tipos sumados; contraseña aparte). Los del ingreso van por cuenta; los de una
 * sesión abierta, por sesión: con una sesión robada no se puede frenar el ingreso de la persona. No da intentos de más
 * a quien adivina, porque abrir otra sesión exige pasar el ingreso.
 */
export const ACCOUNT_ATTEMPTS = { window: 900, max: 10 };
/** Un código TOTP se acepta en tres pasos de 30 s (90 s): no se puede repetir en ese lapso. */
const USED_CODE_SECONDS = 120;

const CODE_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
const PASSWORD_PATHS = new Set([
  '/two-factor/enable', '/two-factor/disable', '/two-factor/get-totp-uri', '/two-factor/generate-backup-codes',
]);

// El contexto del hook de Better Auth: se usa solo lo que hace falta.
type HookContext = Parameters<typeof getSessionFromCtx>[0] & {
  path: string;
  body?: unknown;
  context: object & { returned?: unknown };
};

interface Taken { counter?: string; claim?: string }

const tooMany = (retryAfter: number) => new APIError(
  'TOO_MANY_REQUESTS',
  { code: 'ACCOUNT_TEMPORARILY_LOCKED', message: 'Demasiados intentos. Esperá unos minutos y probá de nuevo.' },
  { 'Retry-After': String(retryAfter) },
);
const unavailable = () => new APIError('FORBIDDEN', {
  code: 'TWO_FACTOR_NOT_AVAILABLE', message: 'El segundo factor todavía no está disponible.',
});

/** La cuenta del desafío, leída de la cookie FIRMADA (la misma que usa el plugin). */
async function challengedUser(ctx: HookContext): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie('two_factor');
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;
  return (await ctx.context.internalAdapter.findVerificationValue(identifier))?.value ?? null;
}

export function twoFactorGuards(deps: TwoFactorGuardDeps) {
  const taken = new WeakMap<object, Taken>();
  const take = async (key: string): Promise<void> => {
    if (!(await deps.hit(key, ACCOUNT_ATTEMPTS.window, ACCOUNT_ATTEMPTS.max))) {
      throw tooMany(await deps.retryAfter(key, ACCOUNT_ATTEMPTS.window));
    }
  };

  return {
    async before(raw: unknown): Promise<void> {
      const ctx = raw as HookContext;
      const isCode = CODE_PATHS.has(ctx.path);
      if (!isCode && !PASSWORD_PATHS.has(ctx.path)) return;
      if (ctx.path === '/two-factor/enable' && !deps.enrollment) throw unavailable();
      const session = await getSessionFromCtx(ctx);
      if (!isCode) {
        if (!session) return; // La librería responde 401.
        const counter = `2fa:pw:${session.user.id}`;
        await take(counter);
        taken.set(ctx.context, { counter });
        return;
      }

      const enabled = (session?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled === true;
      if (session && !enabled) {
        // Sin activar, el único paso válido es confirmar el primer código de la app.
        if (ctx.path === '/two-factor/verify-backup-code') {
          throw new APIError('BAD_REQUEST', { code: 'TWO_FACTOR_NOT_ENABLED', message: 'El segundo factor no está activo.' });
        }
        if (!deps.enrollment) throw unavailable();
      }
      const userId = session?.user.id ?? (await challengedUser(ctx));
      if (!userId) return; // Sin sesión ni desafío válido: la librería lo rechaza.
      const counter = session ? `2fa:session:${session.session.id}` : `2fa:code:${userId}`;
      await take(counter);
      const state: Taken = { counter };
      const code = (ctx.body as { code?: unknown } | undefined)?.code;
      if (ctx.path === '/two-factor/verify-totp' && typeof code === 'string') {
        // Se reserva el código antes de verificarlo: de dos pedidos iguales a la vez, pasa uno.
        const claim = `2fa:used:${userId}:${createHash('sha256').update(code).digest('hex')}`;
        if (!(await deps.hit(claim, USED_CODE_SECONDS, 1))) {
          throw new APIError('UNAUTHORIZED', { code: 'INVALID_CODE', message: 'Invalid code' });
        }
        state.claim = claim;
      }
      taken.set(ctx.context, state);
    },

    /** Lo que salió bien no gasta intentos (pero no reinicia el contador); un código que no entró queda libre. */
    async after(raw: unknown): Promise<void> {
      const ctx = raw as HookContext;
      const state = taken.get(ctx.context);
      if (!state) return;
      if (!(ctx.context.returned instanceof Error)) {
        if (state.counter) await deps.refund(state.counter, ACCOUNT_ATTEMPTS.window);
      } else if (state.claim) {
        await deps.forget(state.claim);
      }
    },
  };
}
