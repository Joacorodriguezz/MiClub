import type { Request } from 'express';
import type { SessionAuth } from '../../shared/types/session-auth';
import { readAuthConfig, verifyIdentity } from './accessToken';
import { AuthUnavailableError, UnauthorizedError } from './errors';

export function readBearerToken(header: string | undefined): string | null {
  if (!header?.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token || /\s/.test(token)) {
    return null;
  }
  return token;
}

export interface Authenticated {
  authUserId: string;
  email: string | null;
}

/**
 * Identifica a quien llama: JWT válido (firma, emisor, audiencia, vencimiento) y, si la
 * API tiene identidad propia, sesión viva. Con la sesión cerrada o la contraseña cambiada
 * el token deja de servir al instante, sin esperar sus 5 minutos.
 */
export async function authenticate(req: Request, auth: SessionAuth | undefined): Promise<Authenticated> {
  const config = auth ? readAuthConfig(process.env, auth.keys) : null;
  if (!auth || !config) {
    throw new AuthUnavailableError();
  }
  const token = readBearerToken(req.header('authorization'));
  if (!token) {
    throw new UnauthorizedError();
  }
  const { authUserId, email, sessionId } = await verifyIdentity(token, config);
  if (auth.sessionAlive) {
    if (!sessionId) throw new UnauthorizedError();
    const alive = await auth.sessionAlive(sessionId).catch(() => {
      throw new AuthUnavailableError();
    });
    if (!alive) throw new UnauthorizedError();
  }
  return { authUserId, email };
}
