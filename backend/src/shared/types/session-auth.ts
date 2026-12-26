import type { PrismaClient } from '@prisma/client';
import type { JWTVerifyGetKey } from 'jose';

/**
 * Configuración de auth que reciben los routers de negocio. Vive en `shared`
 * para que `shared/` no dependa de `modules/auth/`.
 */
export type SessionAuth = {
  runtimeClient: PrismaClient;
  /** Claves para validar el JWT. Sin esto, el JWKS público del proyecto Supabase. */
  keys?: JWTVerifyGetKey;
};
