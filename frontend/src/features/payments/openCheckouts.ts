import { ApiError } from '../../shared/api/client.ts';
import type { CollectionMethod } from '../../shared/types/api';

/** Cuántos cobros abiertos frenaron el pedido. Null: el error es otro. */
export function openCheckoutsIn(error: unknown): number | null {
  const count = error instanceof ApiError && error.status === 409 ? error.details.openCheckouts : undefined;
  return typeof count === 'number' ? count : null;
}

/**
 * Lo que hay que saber de una conexión, o null. Puede haber avisos para revisar sin que falte reconectar: de una cuenta
 * anterior, de un pago repetido o de uno que no se pudo consultar.
 */
export function connectionNotice(m: Pick<CollectionMethod, 'name' | 'reconnectRequired' | 'pendingNotices'>): string | null {
  if (m.reconnectRequired) return lostConnection(m);
  if (m.pendingNotices === 0) return null;
  return `Hay ${m.pendingNotices === 1 ? '1 aviso' : `${m.pendingNotices} avisos`} de pago de ${m.name} para revisar.`;
}

/** «Mercado Pago perdió la conexión. Volvé a conectarlo. Hay 3 avisos de pago en espera.» */
function lostConnection({ name, pendingNotices: n }: Pick<CollectionMethod, 'name' | 'pendingNotices'>): string {
  const waiting = n === 0 ? '' : n === 1 ? ' Hay 1 aviso de pago en espera.' : ` Hay ${n} avisos de pago en espera.`;
  return `${name} perdió la conexión. Volvé a conectarlo.${waiting}`;
}
