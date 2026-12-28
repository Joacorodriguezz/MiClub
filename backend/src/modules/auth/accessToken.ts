import { errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { AUTH_BASE_PATH, JWT_AUDIENCE } from './identityConstants';
import { AuthUnavailableError, UnauthorizedError } from './errors';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * La identidad propia firma los access tokens con ES256 y la API los valida contra el
 * JWKS de esa misma identidad. No se aceptan HS256 ni `alg: none`: la API no guarda
 * ningún secret de firma que se pueda usar para falsificar un token.
 */
const ALLOWED_ALGORITHMS = ['ES256'];

export type AccessTokenConfig = {
  issuer: string;
  audience: string;
  keys: JWTVerifyGetKey;
};

/**
 * Lee la config del JWT. Null si falta `AUTH_BASE_URL` (http/https) o las claves.
 * `keys` son las claves públicas de la identidad (`Identity.keys`) o, en tests, un
 * JWKS local. No hay valores por defecto: sin claves no se valida nada.
 */
export function readAuthConfig(env: NodeJS.ProcessEnv = process.env, keys?: JWTVerifyGetKey): AccessTokenConfig | null {
  const baseUrl = env.AUTH_BASE_URL?.trim().replace(/\/+$/, '');
  if (!baseUrl || !/^https?:\/\//.test(baseUrl) || !keys) {
    return null;
  }
  return { issuer: `${baseUrl}${AUTH_BASE_PATH}`, audience: JWT_AUDIENCE, keys };
}

/**
 * Valida un access token. Exige firma, emisor, audiencia, vencimiento y `sub` UUID.
 * No devuelve el email ni ningún otro claim.
 */
export async function verifyAccessToken(
  token: string,
  config: AccessTokenConfig,
): Promise<{ authUserId: string; sessionId: string | null }> {
  const { authUserId, sessionId } = await verifyIdentity(token, config);
  return { authUserId, sessionId };
}

/**
 * Igual que `verifyAccessToken`, con el email. Solo lo usa el alta de usuario y de
 * club, que necesitan guardarlo; el resto de la API no lo recibe.
 */
export async function verifyIdentity(
  token: string,
  config: AccessTokenConfig,
): Promise<{ authUserId: string; email: string | null; sessionId: string | null }> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, config.keys, {
      algorithms: ALLOWED_ALGORITHMS,
      issuer: config.issuer,
      audience: config.audience,
      requiredClaims: ['exp', 'sub'],
    }));
  } catch (error) {
    // Si las claves no se pudieron leer no es culpa del token: 503, no 401.
    if (!(error instanceof joseErrors.JOSEError)) {
      throw new AuthUnavailableError();
    }
    throw new UnauthorizedError();
  }

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new UnauthorizedError();
  }

  if (typeof payload.sub !== 'string' || !UUID_PATTERN.test(payload.sub)) {
    throw new UnauthorizedError();
  }

  return {
    authUserId: payload.sub,
    email: typeof payload.email === 'string' && payload.email ? payload.email.toLowerCase() : null,
    sessionId: typeof payload.sid === 'string' && UUID_PATTERN.test(payload.sid) ? payload.sid : null,
  };
}
