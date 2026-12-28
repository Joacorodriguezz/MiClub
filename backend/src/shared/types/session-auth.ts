import type { PrismaClient } from '@prisma/client';
import type { JWTVerifyGetKey } from 'jose';
import type { IdentityPort } from './identity';

/**
 * Configuración de auth que reciben los routers de negocio. Vive en `shared`
 * para que `shared/` no dependa de `modules/auth/`.
 */
export type SessionAuth = {
  runtimeClient: PrismaClient;
  /** Pool de las rutas del socio. Sin él se usa `runtimeClient` (tests). */
  memberClient?: PrismaClient;
  /** Claves públicas para validar el JWT (las de la propia identidad). Sin esto, el token no se valida. */
  keys?: JWTVerifyGetKey;
  /**
   * ¿La sesión del token (`sid`) sigue viva? Corta la sesión al instante cuando se cierra
   * o se cambia la contraseña, sin esperar los 5 minutos del JWT. Sin esto, vale el JWT.
   */
  sessionAlive?: (sessionId: string) => Promise<boolean>;
  identity?: IdentityPort;
  /** URL pública del frontend, sin barra final: arma los links de invitación. */
  frontendUrl?: string;
};
