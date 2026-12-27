import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly } from '../../shared/utils/dates';
import { arDate } from './ledger-sql';

/**
 * Recargos que quedaron puestos sobre una cuota pagada en término **según la fecha del pago**: una transferencia que
 * se identificó tarde, o un pago que se revirtió para corregirlo y se volvió a cargar con su fecha. No se anulan
 * solos: se listan para que una persona los revise. Una cuota está paga en término si tiene algún pago aplicado y
 *  - los pagos anteriores al día del recargo que se le aplicaron alcanzan para lo que se cobraba, o
 *  - la plata que la cuenta había pagado antes de ese día alcanzaba para todas sus cuotas hasta esa (sin contar lo
 *    que se fue en recargos anteriores). Esto cubre que los pagos se hayan cargado en otro orden.
 */

interface Row {
  id: string;
  source_charge_id: string;
  paid_in_time: boolean;
}

const lateFeeRows = (tx: TenantTransaction, organizationId: string, scope: Prisma.Sql) => tx.$queryRaw<Row[]>`
  WITH fees AS (
    SELECT f.id, f.organization_id, f.account_id, f.source_charge_id, f.due_date AS fee_date, s.due_date AS source_due,
           s.amount_cents - COALESCE((SELECT SUM(d.amount_cents) FROM charge_adjustments d
             WHERE d.organization_id = f.organization_id AND d.charge_id = s.id), 0) AS source_net,
           bp.year * 12 + bp.month AS source_month,
           EXISTS (SELECT 1 FROM payment_allocations a WHERE a.organization_id = f.organization_id AND a.charge_id = s.id
             AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = a.payment_id)) AS source_has_payment
    FROM charges f
    JOIN charges s ON s.organization_id = f.organization_id AND s.id = f.source_charge_id
    JOIN billing_periods bp ON bp.organization_id = s.organization_id AND bp.id = s.billing_period_id
    WHERE f.organization_id = ${organizationId}::uuid AND f.source_charge_id IS NOT NULL ${scope})
  SELECT fees.id, fees.source_charge_id,
         (fees.source_has_payment AND fees.source_net > 0 AND (
            COALESCE((SELECT SUM(a.amount_cents) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
               WHERE a.organization_id = fees.organization_id AND a.charge_id = fees.source_charge_id
                 AND ${arDate(Prisma.sql`p.paid_at`)} < fees.fee_date
                 AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)), 0) >= fees.source_net
            OR
            COALESCE((SELECT SUM(p.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM payment_allocations a
                          JOIN charges l ON l.organization_id = a.organization_id AND l.id = a.charge_id AND l.type = 'LATE_FEE'
                            AND l.due_date < fees.fee_date
                          WHERE a.organization_id = p.organization_id AND a.payment_id = p.id), 0)
               -- Lo adelantado para meses posteriores no estaba disponible para esta cuota.
               - COALESCE((SELECT SUM(v.amount_cents) FROM payment_advances v
                   WHERE v.organization_id = p.organization_id AND v.payment_id = p.id
                     AND v.year * 12 + v.month > fees.source_month
                     AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x
                       WHERE x.organization_id = v.organization_id AND x.advance_id = v.id)), 0))
               FROM payments p
               WHERE p.organization_id = fees.organization_id AND p.account_id = fees.account_id
                 AND ${arDate(Prisma.sql`p.paid_at`)} < fees.fee_date
                 AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)), 0)
            >= (SELECT SUM(c.amount_cents - COALESCE((SELECT SUM(d.amount_cents) FROM charge_adjustments d
                          WHERE d.organization_id = c.organization_id AND d.charge_id = c.id), 0))
                FROM charges c
                WHERE c.organization_id = fees.organization_id AND c.account_id = fees.account_id
                  AND c.type <> 'LATE_FEE' AND c.due_date <= fees.source_due)
         )) AS paid_in_time
  FROM fees`;

/** Recargos de una cuenta, por id del cargo de recargo. */
export async function accountLateFees(tx: TenantTransaction, organizationId: string, accountId: string) {
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`AND f.account_id = ${accountId}::uuid`);
  return new Map(rows.map((r) => [r.id, { sourceChargeId: r.source_charge_id, sourcePaidInTime: r.paid_in_time }] as const));
}

/** Ids de los recargos a revisar de todo el club: pagados en término y todavía sin anular. */
export async function lateFeeIdsToReview(tx: TenantTransaction, organizationId: string): Promise<string[]> {
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`
    AND f.amount_cents > COALESCE((SELECT SUM(d.amount_cents) FROM charge_adjustments d
      WHERE d.organization_id = f.organization_id AND d.charge_id = f.id), 0)`);
  return rows.filter((r) => r.paid_in_time).map((r) => r.id);
}

/** Lista para revisar. Anular uno: `POST /charges/:chargeId/adjustments` con `type: VOID`, aunque ya esté pago. */
export async function listLateFeesToReview(tx: TenantTransaction, organizationId: string) {
  const ids = await lateFeeIdsToReview(tx, organizationId);
  const fees = await tx.charge.findMany({
    where: { organizationId, id: { in: ids } },
    orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, accountId: true, personId: true, concept: true, amountCents: true, dueDate: true, sourceChargeId: true,
      account: { select: { name: true } },
      person: { select: { firstName: true, lastName: true } },
      billingPeriod: { select: { year: true, month: true } },
      adjustments: { select: { amountCents: true } },
      allocations: { where: { payment: { reversal: null } }, select: { amountCents: true } },
    },
  });
  const items = fees.map((f) => {
    const netCents = f.amountCents - f.adjustments.reduce((acc, a) => acc + a.amountCents, 0n);
    const paidCents = f.allocations.reduce((acc, a) => acc + a.amountCents, 0n);
    return {
      chargeId: f.id, sourceChargeId: f.sourceChargeId!, accountId: f.accountId, accountName: f.account.name,
      personId: f.personId, personName: f.person ? `${f.person.lastName}, ${f.person.firstName}` : null,
      concept: f.concept, period: f.billingPeriod, amountCents: netCents, paidCents,
      outstandingCents: netCents - paidCents, dueDate: formatDateOnly(f.dueDate),
    };
  });
  return { count: items.length, items };
}
