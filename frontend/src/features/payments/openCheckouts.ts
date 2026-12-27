import { ApiError } from '../../shared/api/client.ts';
import type { CollectionMethod } from '../../shared/types/api';

/** Cuántos cobros abiertos frenaron el pedido. Null: el error es otro. */
export function openCheckoutsIn(error: unknown): number | null {
  const count = error instanceof ApiError && error.status === 409 ? error.details.openCheckouts : undefined;
  return typeof count === 'number' ? count : null;
}

/** «Mercado Pago perdió la conexión. Volvé a conectarlo. Hay 3 avisos de pago en espera.» */
export function lostConnection({ name, pendingNotices: n }: Pick<CollectionMethod, 'name' | 'pendingNotices'>): string {
  const waiting = n === 0 ? '' : n === 1 ? ' Hay 1 aviso de pago en espera.' : ` Hay ${n} avisos de pago en espera.`;
  return `${name} perdió la conexión. Volvé a conectarlo.${waiting}`;
}
