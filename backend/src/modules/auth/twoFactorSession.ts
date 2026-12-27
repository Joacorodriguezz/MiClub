import { randomBytes } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';

/**
 * Lo que pasa cuando una respuesta de identidad ya está decidida. Va DESPUÉS del plugin
 * `twoFactor` en la lista: así sabe si el ingreso terminó en sesión o quedó esperando el
 * segundo paso (los `hooks.after` generales de la librería corren antes que los de los plugins).
 */
export interface SessionRulesDeps {
  /** Anota IP y dispositivo de una sesión que se concedió, y pone la cookie del dispositivo. */
  rememberLogin(ctx: unknown, email: string): Promise<void>;
  /** Borra las demás sesiones de la cuenta (menos `keepSessionId`). */
  revokeOtherSessions(userId: string, keepSessionId: string): Promise<void>;
  /** Olvida los dispositivos que saltean el segundo paso. */
  revokeTrustedDevices(userId: string): Promise<void>;
}

const VERIFY_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
/** Ingreso terminado: acá, y solo acá, la IP y el dispositivo pasan a ser conocidos. */
const GRANTING_PATHS = new Set(['/sign-in/email', ...VERIFY_PATHS]);

/** Respuestas que traen el token de SESIÓN. `/token` devuelve el JWT de 5 minutos: ese sí va en el body. */
const SESSION_TOKEN_PATHS = new Set([...GRANTING_PATHS, '/change-password']);

type Returned = { token?: unknown; user?: { id?: string; email?: string } };

export function sessionRules(deps: SessionRulesDeps): BetterAuthPlugin {
  return {
    id: 'miclub-session-rules',
    hooks: {
      after: [{
        matcher: () => true,
        handler: createAuthMiddleware(async (ctx) => {
          const returned = ctx.context.returned;
          if (!returned || typeof returned !== 'object' || returned instanceof Error || returned instanceof Response) return;
          const body = returned as Returned;
          const current = ctx.context.session;
          const fresh = ctx.context.newSession;

          // Sigue pendiente el segundo paso: la respuesta no trae `token`.
          if (GRANTING_PATHS.has(ctx.path) && 'token' in body && body.user?.email) {
            await deps.rememberLogin(ctx, body.user.email.toLowerCase());
          }
          // Activar (primera verificación con sesión abierta) o desactivar el segundo factor corta las demás
          // sesiones y los dispositivos de confianza: una sesión robada antes no sobrevive al cambio.
          const activated = VERIFY_PATHS.has(ctx.path) && current?.session && !current.user.twoFactorEnabled;
          const disabled = ctx.path === '/two-factor/disable';
          if (activated || disabled) {
            const userId = current!.user.id;
            await deps.revokeOtherSessions(userId, fresh?.session.id ?? current!.session.id);
            await deps.revokeTrustedDevices(userId);
          }
          if (ctx.path === '/change-password' && body.user?.id) await deps.revokeTrustedDevices(body.user.id);
          // El token de sesión va solo en la cookie HttpOnly: no se repite en el body.
          if (SESSION_TOKEN_PATHS.has(ctx.path) && typeof body.token === 'string') return ctx.json({ ...body, token: null });
        }),
      }],
    },
  };
}

export const newDeviceId = () => randomBytes(32).toString('base64url');
