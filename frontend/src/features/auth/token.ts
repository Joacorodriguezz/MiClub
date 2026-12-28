/**
 * Lectura de un JWT de acceso. NO valida la firma (eso lo hace la API en cada pedido):
 * solo sirve para saber quién es y cuándo vence, y así renovarlo a tiempo.
 */
export interface TokenClaims {
  sub: string;
  email: string;
  /** Segundos desde la época. */
  exp: number;
}

export function readClaims(token: string): TokenClaims | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const json = new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)));
    const claims = JSON.parse(json) as Partial<TokenClaims>;
    if (typeof claims.sub !== 'string' || typeof claims.exp !== 'number') return null;
    return { sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : '', exp: claims.exp };
  } catch {
    return null;
  }
}

/** Renueva con 30 segundos de margen: un pedido en vuelo no debe llegar con el token vencido. */
export const RENEW_MARGIN_SECONDS = 30;

export function isFresh(exp: number, nowMs: number, marginSeconds = RENEW_MARGIN_SECONDS): boolean {
  return exp * 1000 - nowMs > marginSeconds * 1000;
}
