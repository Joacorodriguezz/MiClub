import { randomBytes } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';

/**
 * Lo que pasa cuando una respuesta de identidad ya está decidida. Va DESPUÉS del plugin
 * `twoFactor` en la lista: así sabe si el ingreso terminó en sesión o quedó esperando el
 * segundo paso (los `hooks.after` generales de la librería corren antes que los de los plugins).
 */
export interface SessionRulesDeps {
  /** ¿Se puede activar el segundo factor? La web lo lee de `/get-session` para no ofrecer lo que está apagado. */
  enrollment: boolean;
  /** Anota IP y dispositivo de una sesión que se concedió, y pone la cookie del dispositivo. */
  rememberLogin(ctx: unknown, email: string): Promise<void>;
  /** Borra las demás sesiones de la cuenta (menos `keepSessionId`). */
  revokeOtherSessions(userId: string, keepSessionId: string): Promise<void>;
  /** Olvida los dispositivos que saltean el segundo paso. */
  revokeTrustedDevices(userId: string): Promise<void>;
  /** Anota un cambio del segundo factor: quién, cuándo y qué. Sin secretos. */
  audit(userId: string, event: SecurityEvent): Promise<void>;
}

export type SecurityEvent =
  | 'two_factor.enabled' | 'two_factor.disabled' | 'two_factor.backup_codes_regenerated' | 'two_factor.backup_code_used';

const VERIFY_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
/** Ingreso terminado: acá, y solo acá, la IP y el dispositivo pasan a ser conocidos. */
const GRANTING_PATHS = new Set(['/sign-in/email', ...VERIFY_PATHS]);

/** Respuestas que traen el token de SESIÓN. `/token` devuelve el JWT de 5 minutos: ese sí va en el body. */
const SESSION_TOKEN_PATHS = new Set([...GRANTING_PATHS, '/change-password']);

type SessionData = { token?: unknown };
type Returned = { token?: unknown; status?: unknown; session?: SessionData; user?: { id?: string; email?: string } };
const withoutToken = <T extends SessionData>({ token: _token, ...rest }: T) => rest;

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

          // Ninguna lectura de sesiones devuelve su token: la cookie es `HttpOnly` para que la página no lo lea.
          if (ctx.path === '/list-sessions' && Array.isArray(returned)) return ctx.json((returned as SessionData[]).map(withoutToken));
          if ((ctx.path === '/get-session' || ctx.path === '/update-session') && body.session) {
            return ctx.json({ ...body, session: withoutToken(body.session), twoFactorAvailable: deps.enrollment });
          }

          // Sigue pendiente el segundo paso: la respuesta no trae `token`.
          if (GRANTING_PATHS.has(ctx.path) && typeof body.token === 'string' && body.user?.email) {
            await deps.rememberLogin(ctx, body.user.email.toLowerCase());
          }
          // Activar (primera verificación con sesión abierta) o desactivar el segundo factor corta las demás
          // sesiones y los dispositivos de confianza: una sesión robada antes no sobrevive al cambio.
          const activated = ctx.path === '/two-factor/verify-totp' && current?.session && !current.user.twoFactorEnabled;
          const disabled = ctx.path === '/two-factor/disable';
          if (activated || disabled) {
            const userId = current!.user.id;
            await deps.revokeOtherSessions(userId, fresh?.session.id ?? current!.session.id);
            await deps.revokeTrustedDevices(userId);
          }
          if (activated) await deps.audit(current!.user.id, 'two_factor.enabled');
          if (disabled) await deps.audit(current!.user.id, 'two_factor.disabled');
          if (ctx.path === '/two-factor/generate-backup-codes' && current) {
            await deps.audit(current.user.id, 'two_factor.backup_codes_regenerated');
          }
          if (ctx.path === '/two-factor/verify-backup-code' && body.user?.id) {
            await deps.audit(body.user.id, 'two_factor.backup_code_used');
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
