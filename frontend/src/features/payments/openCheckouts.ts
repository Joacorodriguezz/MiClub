import { ApiError } from '../../shared/api/client.ts';
import type { CollectionMethod } from '../../shared/types/api';

/** Cuántos cobros abiertos frenaron el pedido. Null: el error es otro. */
export function openCheckoutsIn(error: unknown): number | null {
  const count = error instanceof ApiError && error.status === 409 ? error.details.openCheckouts : undefined;
  return typeof count === 'number' ? count : null;
}

/**
 * Lo que el dueño tiene que saber de una conexión, o null. Puede haber avisos en espera sin que falte reconectar: son de la
 * cuenta que el club usaba antes.
 */
export function connectionNotice(m: Pick<CollectionMethod, 'name' | 'reconnectRequired' | 'pendingNotices'>): string | null {
  if (m.reconnectRequired) return lostConnection(m);
  if (m.pendingNotices === 0) return null;
  const one = m.pendingNotices === 1;
  return `Hay ${one ? '1 aviso' : `${m.pendingNotices} avisos`} de pago de la cuenta de ${m.name} que usabas antes. Para ${one ? 'acreditarlo' : 'acreditarlos'}, volvé a conectarla.`;
}

/** «Mercado Pago perdió la conexión. Volvé a conectarlo. Hay 3 avisos de pago en espera.» */
function lostConnection({ name, pendingNotices: n }: Pick<CollectionMethod, 'name' | 'pendingNotices'>): string {
  const waiting = n === 0 ? '' : n === 1 ? ' Hay 1 aviso de pago en espera.' : ` Hay ${n} avisos de pago en espera.`;
  return `${name} perdió la conexión. Volvé a conectarlo.${waiting}`;
}
