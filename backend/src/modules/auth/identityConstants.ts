/**
 * Constantes del contrato del token. Aparte de `identity.ts` para que validar un token no
 * cargue la librería de identidad (ni los tests unitarios la necesiten).
 */
export const AUTH_BASE_PATH = '/api/auth';
export const JWT_AUDIENCE = 'miclub-api';
/** Vida del JWT. El frontend lo renueva con el token de sesión. */
export const JWT_LIFETIME = '5m';
