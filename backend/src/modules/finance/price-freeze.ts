import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { toJson } from '../audit/audit.service';
import { slotKey } from './advances';

/**
 * «Una cuota adelantada respeta el precio pagado»: al emitir, la suba de lista se cubre con una bonificación
 * explícita. Se congela la suba de precio, no los cambios de la familia (categoría, disciplina, beca o descuento): para
 * separarlos se vuelve a calcular la cuota de hoy con la lista que regía al pagar. Los precios no se pisan (cada cambio
 * es una fila nueva), así que esa lista se puede reconstruir.
 */

export interface PriceCutoff {
  /** Solo las filas de precio cargadas hasta este momento. */
  at: Date;
  /** Vencimiento con el que se cotizó; si falta, el del período. */
  dueDate: string | null;
  /**
   * Cuota por cuenta: quien se cargó después de `at` no estaba en lo adelantado. Se le calcula la lista de esta fecha, o
   * la de hoy si falta.
   */
  newcomersAt?: Date;
}

/** Por cuota (`slotKey`) en la emisión por disciplinas; por cuenta en la emisión por cuenta. */
export type PriceCutoffs = ReadonlyMap<string, PriceCutoff>;

export interface PriceRow {
  amount_cents: bigint;
  billing_months: number[] | null;
  valid_from: string;
  created_at: Date;
}

/** El precio que regía con esa lista: la misma elección que la emisión, mirando solo lo cargado hasta entonces. */
export function priceAsOf(rows: readonly PriceRow[], at: Date, dueDate: string): PriceRow | undefined {
  const known = rows.filter((r) => r.created_at <= at);
  const newest = (a: PriceRow, b: PriceRow) => b.created_at.getTime() - a.created_at.getTime();
  const started = known.filter((r) => r.valid_from <= dueDate)
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from) || newest(a, b));
  return started[0] ?? known.sort((a, b) => a.valid_from.localeCompare(b.valid_from) || newest(a, b))[0];
}

/** Los adelantos del mes que conservan su precio. Un pago anulado o con algo devuelto no lo conserva. */
export function frozenAdvances(tx: TenantTransaction, organizationId: string, period: { year: number; month: number }) {
  return tx.paymentAdvance.findMany({
    where: {
      organizationId, year: period.year, month: period.month, freezePrice: true,
      settlement: { is: null }, release: { is: null }, payment: { reversal: null, refunds: { none: {} } },
    },
    select: {
      id: true, accountId: true, personId: true, disciplineId: true, year: true, month: true, amountCents: true,
      quotedAt: true, quotedDueDate: true,
    },
  });
}
export type FrozenAdvance = Awaited<ReturnType<typeof frozenAdvances>>[number];

export const cutoffOf = (a: FrozenAdvance): PriceCutoff =>
  ({ at: a.quotedAt, dueDate: a.quotedDueDate?.toISOString().slice(0, 10) ?? null });

export const frozenSlot = (a: FrozenAdvance) => slotKey(a);

/**
 * La regla: lo que se cobraría hoy menos lo que se cobraría con los precios pagados, nunca negativo. Los dos se
 * calculan con la situación de hoy de la familia, así que lo que cambió (beca, categoría, disciplina) pesa igual en
 * ambos y solo queda la suba de lista.
 */
export function freezeCents(netNow: bigint, netAtPayment: bigint): bigint {
  return netNow > netAtPayment ? netNow - netAtPayment : 0n;
}

export async function applyPriceFreeze(
  tx: TenantTransaction,
  organizationId: string,
  discounts: readonly { chargeId: string; advanceId: string; cents: bigint }[],
  userId: string | null,
) {
  if (discounts.length === 0) return;
  await tx.chargeAdjustment.createMany({
    data: discounts.map((d) => ({
      organizationId, chargeId: d.chargeId, advanceId: d.advanceId, type: 'DISCOUNT' as const, kind: 'PRICE_FREEZE' as const,
      amountCents: d.cents, reason: 'Precio congelado por pago adelantado', userId,
    })),
  });
  // En bloque: una escritura por cuota no entra en el tiempo de una emisión grande.
  await tx.auditLog.createMany({
    data: discounts.map((d) => ({
      organizationId, userId, entity: 'charge', entityId: d.chargeId, action: 'price-freeze',
      after: toJson({ advanceId: d.advanceId, amountCents: d.cents }),
    })),
  });
}
