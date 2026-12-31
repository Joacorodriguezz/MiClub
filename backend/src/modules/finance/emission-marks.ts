import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { audit } from '../audit/audit.service';

/**
 * Cuándo terminó de emitirse cada cuota. `charges.created_at` marca el principio de la emisión, que en un club grande
 * dura decenas de segundos: quien pagó mientras tanto pagó antes de ver la cuota. Cada emisión (también la que completa
 * un mes) fecha sus cargos con su inicio y al final deja asentado cuándo terminó.
 */

export const EMISSION_MARK = 'issue-finished';

/** El reloj de la base, no el inicio de la transacción. */
export async function clockNow(tx: TenantTransaction): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return rows[0]!.now;
}

export async function recordEmission(
  tx: TenantTransaction, organizationId: string, periodId: string, userId: string | null, startedAt: Date,
): Promise<void> {
  await audit(tx, organizationId, {
    userId, entity: 'billing_period', entityId: periodId, action: EMISSION_MARK,
    after: { chargesAt: startedAt.toISOString(), finishedAt: (await clockNow(tx)).toISOString() },
  });
}

export interface EmittedCharge {
  createdAt: Date;
  billingPeriod: { id: string; issuedAt: Date | null } | null;
}

/** Para cargos de esos períodos: cuándo quedaron emitidos. Ante la duda, lo más tarde. */
export async function emittedAt(
  tx: TenantTransaction, organizationId: string, periodIds: string[],
): Promise<(charge: EmittedCharge) => Date> {
  const marks = await tx.auditLog.findMany({
    where: { organizationId, entity: 'billing_period', entityId: { in: periodIds }, action: EMISSION_MARK },
    select: { entityId: true, after: true },
  });
  const finished = new Map(marks.map((m) => {
    const { chargesAt, finishedAt } = m.after as { chargesAt: string; finishedAt: string };
    return [`${m.entityId}|${chargesAt}`, new Date(finishedAt)] as const;
  }));
  return ({ createdAt, billingPeriod }) => {
    if (!billingPeriod) return createdAt;
    const marked = finished.get(`${billingPeriod.id}|${createdAt.toISOString()}`);
    if (marked) return marked;
    // Cuotas anteriores a las marcas: la fecha de emisión del período, salvo en las que se completaron después.
    return billingPeriod.issuedAt && billingPeriod.issuedAt > createdAt ? billingPeriod.issuedAt : createdAt;
  };
}
