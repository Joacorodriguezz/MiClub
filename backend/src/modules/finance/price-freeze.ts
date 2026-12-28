import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { audit } from '../audit/audit.service';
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
 * Cuánto cubre el congelado: la parte de la diferencia contra lo adelantado que explica la suba de lista
 * (`netNow − netAtPayment`). Si la cuota bajó o la diferencia es de la familia, nada de eso.
 */
export function freezeCents(netNow: bigint, netAtPayment: bigint, advanced: bigint): bigint {
  const difference = netNow - advanced;
  const rise = netNow - netAtPayment;
  const cents = difference < rise ? difference : rise;
  return cents > 0n ? cents : 0n;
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
  for (const d of discounts) {
    await audit(tx, organizationId, {
      userId, entity: 'charge', entityId: d.chargeId, action: 'price-freeze', after: { advanceId: d.advanceId, amountCents: d.cents },
    });
  }
}
