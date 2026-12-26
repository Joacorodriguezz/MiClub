import { betterAuth } from 'better-auth';
import { bearer, jwt, admin } from 'better-auth/plugins';
import { Pool } from 'pg';

export type BetterAuthEnv = {
  /** Conexión del rol `miclub_auth` (solo ve el esquema `auth`). */
  databaseUrl: string;
  /** Origen público de la API, sin barra final. */
  baseUrl: string;
  secret: string;
  /** Guarda el link; en el spike es una tabla. No se manda ningún mail. */
  sendLink: (to: string, kind: 'reset', url: string) => Promise<void>;
  /** Solo tests: ventana/tope de /sign-in/email. */
  signInLimit?: { window: number; max: number };
  /** Cabeceras de IP confiables (las que pone el proxy). Default de la librer�a: x-forwarded-for. */
  ipAddressHeaders?: string[];
  /** Solo tests: emite tokens con otro emisor/audiencia/vencimiento con la misma clave. */
  jwtOverride?: { issuer?: string; audience?: string; expirationTime?: string };
};

/**
 * Better Auth con tablas en el esquema `auth` (search_path en la conexión),
 * ids UUID, registro público cerrado y JWT con el mismo contrato que hoy valida
 * `accessToken.ts`: emisor `${baseUrl}/auth/v1`, audiencia y `role` = `authenticated`,
 * ES256, JWKS en `/auth/v1/.well-known/jwks.json`.
 */
export function createBetterAuth(env: BetterAuthEnv) {
  const pool = new Pool({ connectionString: env.databaseUrl, options: '-c search_path=auth' });
  const auth = betterAuth({
    appName: 'MiClub',
    baseURL: env.baseUrl,
    basePath: '/auth/v1',
    secret: env.secret,
    database: pool,
    advanced: {
      database: { generateId: 'uuid' },
      ...(env.ipAddressHeaders ? { ipAddress: { ipAddressHeaders: env.ipAddressHeaders } } : {}),
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        // Sin await en producción (timing); acá se espera para poder testear.
        await env.sendLink(user.email, 'reset', url);
      },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 10,
      max: 100,
      customRules: {
        '/sign-in/email': env.signInLimit ?? { window: 10, max: 3 },
      },
    },
    plugins: [
      admin(),
      bearer(),
      jwt({
        jwks: { keyPairConfig: { alg: 'ES256' }, jwksPath: '/.well-known/jwks.json' },
        jwt: {
          issuer: env.jwtOverride?.issuer ?? `${env.baseUrl}/auth/v1`,
          audience: env.jwtOverride?.audience ?? 'authenticated',
          expirationTime: env.jwtOverride?.expirationTime ?? '15m',
          definePayload: ({ user }) => ({ role: 'authenticated', email: user.email }),
        },
      }),
    ],
  });
  return { auth, pool };
}
