/**
 * ¿Tiene sentido volver a pedir después de este error? Un link inválido o vencido (404),
 * un acceso denegado o un pedido mal formado dan lo mismo cada vez: ofrecer
 * «Reintentar» solo confunde. Se reintenta lo que puede cambiar solo: sin
 * conexión (0), tiempo agotado (408), demasiados pedidos (429) y fallas del servidor.
 */
export function isRetryable(status: number | undefined): boolean {
  if (status === undefined) return true;
  if (status >= 400 && status < 500) return status === 408 || status === 429;
  return true;
}
