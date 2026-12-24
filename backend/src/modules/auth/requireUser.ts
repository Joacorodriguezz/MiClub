import type { Request, RequestHandler } from 'express';
import { assertRuntimeConnection } from '../../infrastructure/database/runtimeClient';
import { readAuthConfig, verifyIdentity } from './accessToken';
import { AuthUnavailableError, HttpError, UnauthorizedError } from './errors';
import { readBearerToken, sendAuthError } from './requireTenant';
import type { SessionAuth } from './router';

export interface UserContext {
  authUserId: string;
  email: string;
}

const users = new WeakMap<Request, UserContext>();

/** Usuario autenticado que todavía no eligió club: alta de club y "mis clubes". */
export function requireUser(auth: SessionAuth | undefined): RequestHandler {
  return (req, res, next) => {
    void (async () => {
      const config = auth ? readAuthConfig(process.env, auth.keys) : null;
      if (!auth || !config) throw new AuthUnavailableError();
      const token = readBearerToken(req.header('authorization'));
      if (!token) throw new UnauthorizedError();
      const { authUserId, email } = await verifyIdentity(token, config);
      if (!email) throw new HttpError(403, 'La cuenta no tiene un email');
      await assertRuntimeConnection(auth.runtimeClient).catch(() => {
        throw new AuthUnavailableError();
      });
      users.set(req, { authUserId, email });
    })().then(
      () => next(),
      (error: unknown) => sendAuthError(res, error),
    );
  };
}

export function getUser(req: Request): UserContext {
  const user = users.get(req);
  if (!user) throw new UnauthorizedError();
  return user;
}
