import type { TenantTransaction } from '../../infrastructure/database/tenant';

/**
 * Ese pago deja de cubrir hasta `cents` de lo que había pagado, del cargo más nuevo al más viejo, con contraasientos.
 * Devuelve cuánto se desaplicó. Se llama con la cuenta bloqueada; el reparto posterior lo vuelve a cubrir si hay saldo.
 */
export async function unapply(
  tx: TenantTransaction, organizationId: string, paymentId: string, cents: bigint,
): Promise<bigint> {
  if (cents <= 0n) return 0n;
  const applied = await tx.paymentAllocation.groupBy({
    by: ['chargeId'], where: { organizationId, paymentId }, _sum: { amountCents: true },
  });
  const byCharge = new Map(applied.map((a) => [a.chargeId, a._sum.amountCents ?? 0n]));
  const charges = await tx.charge.findMany({
    where: { organizationId, id: { in: [...byCharge].filter(([, total]) => total > 0n).map(([id]) => id) } },
    orderBy: [{ dueDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  let left = cents;
  const releases = [];
  for (const { id: chargeId } of charges) {
    if (left <= 0n) break;
    const total = byCharge.get(chargeId)!;
    const taken = total < left ? total : left;
    left -= taken;
    releases.push({ organizationId, paymentId, chargeId, amountCents: -taken });
  }
  if (releases.length > 0) await tx.paymentAllocation.createMany({ data: releases });
  return cents - left;
}
