/**
 * ¿Es un entorno donde la seguridad no se relaja? Solo `development` y `test` son de
 * desarrollo, y hay que decirlo explícito: un `NODE_ENV` ausente (o mal escrito) se trata
 * como producción en todo lo que sea seguridad (cookies Secure, proxies de confianza,
 * transporte de mails, secretos). Equivocarse acá cierra de más, no deja abierto.
 */
export function isProductionLike(env: NodeJS.ProcessEnv = process.env): boolean {
  const name = env.NODE_ENV?.trim().toLowerCase();
  return name !== 'development' && name !== 'test';
}
