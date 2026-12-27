import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly } from '../../shared/utils/dates';
import { arDate, withHashJoins } from './ledger-sql';

/**
 * Recargos que quedaron puestos sobre una cuota pagada en término **según la fecha del pago**: una transferencia que
 * se identificó tarde, o un pago que se revirtió para corregirlo y se volvió a cargar con su fecha. No se anulan
 * solos: se listan para que una persona los revise.
 *
 * La cuota está paga en término si tiene algún pago aplicado y, de cada pago con fecha anterior al recargo, alcanza
 * sumando: lo aplicado a esa cuota o a ese recargo, lo que quedó sin aplicar, y lo que fue a otros cargos solo hasta
 * el importe que la cuota **ya tenía cubierto cuando ese pago se cargó** (se fue a otro lado por el orden de carga, no
 * porque la familia lo haya elegido).
 *
 * La corre el Inicio: es una sola consulta por conjuntos, sin subconsultas por fila, y con su propio `withHashJoins`
 * (sin estadísticas al día, por ejemplo después de una carga masiva, el planificador elige loops anidados y tarda
 * segundos en vez de décimas).
 */

interface Row {
  id: string;
  source_charge_id: string;
  paid_in_time: boolean;
}

const lateFeeRows = (tx: TenantTransaction, organizationId: string, scope: Prisma.Sql) => withHashJoins(tx, async () => tx.$queryRaw<Row[]>`
  /* late-fee-review */
  WITH adj AS MATERIALIZED (
    SELECT charge_id, SUM(amount_cents) AS total FROM charge_adjustments
    WHERE organization_id = ${organizationId}::uuid GROUP BY charge_id),
  fees AS MATERIALIZED (
    SELECT f.id, f.account_id, f.source_charge_id, f.due_date AS fee_date,
           s.amount_cents - COALESCE(sa.total, 0) AS source_net, bp.year * 12 + bp.month AS source_month
    FROM charges f
    JOIN charges s ON s.organization_id = f.organization_id AND s.id = f.source_charge_id
    JOIN billing_periods bp ON bp.organization_id = s.organization_id AND bp.id = s.billing_period_id
    LEFT JOIN adj sa ON sa.charge_id = s.id
    LEFT JOIN adj fa ON fa.charge_id = f.id
    WHERE f.organization_id = ${organizationId}::uuid AND f.source_charge_id IS NOT NULL ${scope}),
  pay AS MATERIALIZED (
    SELECT p.id, p.account_id, p.amount_cents, p.created_at, ${arDate(Prisma.sql`p.paid_at`)} AS paid_on
    FROM payments p
    LEFT JOIN payment_reversals r ON r.payment_id = p.id
    WHERE p.organization_id = ${organizationId}::uuid AND r.payment_id IS NULL
      AND p.account_id IN (SELECT account_id FROM fees)),
  al AS MATERIALIZED (
    SELECT a.payment_id, a.charge_id, SUM(a.amount_cents) AS total
    FROM payment_allocations a
    JOIN pay ON pay.id = a.payment_id
    WHERE a.organization_id = ${organizationId}::uuid
    GROUP BY a.payment_id, a.charge_id),
  used AS (SELECT payment_id, SUM(total) AS total FROM al GROUP BY payment_id),
  source AS MATERIALIZED (
    SELECT fees.id AS fee_id, al.payment_id, al.total, pay.created_at
    FROM fees JOIN al ON al.charge_id = fees.source_charge_id JOIN pay ON pay.id = al.payment_id),
  -- Lo adelantado para meses posteriores no estaba disponible para esta cuota.
  advanced AS MATERIALIZED (
    SELECT fees.id AS fee_id, v.payment_id, SUM(v.amount_cents) AS total
    FROM fees
    JOIN payment_advances v ON v.organization_id = ${organizationId}::uuid AND v.account_id = fees.account_id
      AND v.year * 12 + v.month > fees.source_month
    LEFT JOIN payment_advance_releases x ON x.advance_id = v.id
    WHERE x.advance_id IS NULL
    GROUP BY fees.id, v.payment_id),
  intime AS MATERIALIZED (
    SELECT fees.id AS fee_id, pay.id AS payment_id, pay.created_at,
           pay.amount_cents - COALESCE(used.total, 0) AS unapplied, COALESCE(used.total, 0) AS applied,
           COALESCE(src.total, 0) AS to_source, COALESCE(own.total, 0) AS to_fee, COALESCE(advanced.total, 0) AS advanced
    FROM fees
    JOIN pay ON pay.account_id = fees.account_id AND pay.paid_on < fees.fee_date
    LEFT JOIN used ON used.payment_id = pay.id
    LEFT JOIN al src ON src.payment_id = pay.id AND src.charge_id = fees.source_charge_id
    LEFT JOIN al own ON own.payment_id = pay.id AND own.charge_id = fees.id
    LEFT JOIN advanced ON advanced.fee_id = fees.id AND advanced.payment_id = pay.id),
  -- Cuánto tenía cubierto la cuota antes de que se cargara cada pago.
  events AS (
    SELECT fee_id, NULL::uuid AS payment_id, created_at, total AS covers FROM source
    UNION ALL
    SELECT fee_id, payment_id, created_at, 0 FROM intime),
  covered AS (
    SELECT fee_id, payment_id,
           COALESCE(SUM(covers) OVER (PARTITION BY fee_id ORDER BY created_at
             GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
    FROM events),
  counted AS (
    SELECT i.fee_id,
           SUM(i.to_source + i.to_fee
             + GREATEST(i.unapplied + LEAST(i.applied - i.to_source - i.to_fee, c.before) - i.advanced, 0)) AS total
    FROM intime i JOIN covered c ON c.fee_id = i.fee_id AND c.payment_id = i.payment_id
    GROUP BY i.fee_id),
  has_payment AS (SELECT fee_id, SUM(total) AS total FROM source GROUP BY fee_id)
  SELECT fees.id, fees.source_charge_id,
         (fees.source_net > 0 AND COALESCE(has_payment.total, 0) > 0
           AND COALESCE(counted.total, 0) >= fees.source_net) AS paid_in_time
  FROM fees
  LEFT JOIN counted ON counted.fee_id = fees.id
  LEFT JOIN has_payment ON has_payment.fee_id = fees.id`);

/** Recargos de una cuenta, por id del cargo de recargo. */
export async function accountLateFees(tx: TenantTransaction, organizationId: string, accountId: string) {
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`AND f.account_id = ${accountId}::uuid`);
  return new Map(rows.map((r) => [r.id, { sourceChargeId: r.source_charge_id, sourcePaidInTime: r.paid_in_time }] as const));
}

/** Ids de los recargos a revisar de todo el club: pagados en término y todavía sin anular. */
export async function lateFeeIdsToReview(tx: TenantTransaction, organizationId: string): Promise<string[]> {
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`
    AND f.amount_cents > COALESCE(fa.total, 0)`);
  return rows.filter((r) => r.paid_in_time).map((r) => r.id);
}

/** Cuántos se devuelven con detalle: `count` es el total. Se resuelven de a uno, del más viejo al más nuevo. */
export const LATE_FEE_REVIEW_LIMIT = 200;

/** Lista para revisar. Anular uno: `POST /charges/:chargeId/adjustments` con `type: VOID`, aunque ya esté pago. */
export async function listLateFeesToReview(tx: TenantTransaction, organizationId: string) {
  const ids = await lateFeeIdsToReview(tx, organizationId);
  const fees = await tx.charge.findMany({
    where: { organizationId, id: { in: ids } },
    take: LATE_FEE_REVIEW_LIMIT,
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
  return { count: ids.length, items };
}
