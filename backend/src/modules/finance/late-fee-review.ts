import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { arDate, withHashJoins } from './ledger-sql';
import { lockAccount } from './ledger.service';

/**
 * Recargos que quedaron puestos sobre una cuota pagada en término **según la fecha del pago**: una transferencia que
 * se identificó tarde, o un pago que se revirtió para corregirlo y se volvió a cargar con su fecha. No se anulan
 * solos: se listan para que una persona los revise.
 *
 * La cuota está paga en término si tiene algún pago aplicado y, de cada pago con fecha anterior al recargo, alcanza
 * sumando: lo aplicado a esa cuota o a ese recargo, lo que quedó sin aplicar, y lo que fue a otros cargos solo hasta
 * el importe que la cuota **ya tenía cubierto cuando ese pago se cargó** (se fue a otro lado por el orden de carga, no
 * porque la familia lo haya elegido). La plata que ya justifica un recargo de la cuenta no cuenta para otro.
 *
 * La corre el Inicio: la base hace una sola consulta por conjuntos (el reparto de la plata se hace acá), sin subconsultas por fila, y con su propio `withHashJoins`
 * (sin estadísticas al día, por ejemplo después de una carga masiva, el planificador elige loops anidados y tarda
 * segundos en vez de décimas).
 */

/** Una fila por recargo y pago anterior a su fecha (`payment_id` nulo si no hay ninguno). */
interface Row {
  id: string;
  source_charge_id: string;
  open: boolean;
  fee_date: string;
  source_net: bigint;
  has_payment: boolean;
  payment_id: string | null;
  /** Cuándo se cargó ese pago. */
  recorded_at: Date | null;
  amount_cents: bigint;
  /** Lo que ese pago aplicó a la cuota o a su recargo. */
  direct: bigint;
  /** Lo demás de ese pago que todavía podría contar: sin aplicar, o ido a otro lado por el orden de carga. */
  extra: bigint;
}

const lateFeeRows = (tx: TenantTransaction, organizationId: string, scope: Prisma.Sql) => withHashJoins(tx, async () => tx.$queryRaw<Row[]>`
  /* late-fee-review */
  WITH adj AS MATERIALIZED (
    SELECT charge_id, SUM(amount_cents) AS total FROM charge_adjustments
    WHERE organization_id = ${organizationId}::uuid GROUP BY charge_id),
  fees AS MATERIALIZED (
    SELECT f.id, f.account_id, f.source_charge_id, f.due_date AS fee_date,
           f.amount_cents > COALESCE(fa.total, 0) AS open,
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
  first_source AS (SELECT fee_id, MIN(created_at) AS recorded_at FROM source GROUP BY fee_id),
  intime AS MATERIALIZED (
    SELECT fees.id AS fee_id, pay.id AS payment_id, pay.created_at,
           pay.amount_cents - COALESCE(used.total, 0) AS unapplied, COALESCE(used.total, 0) AS applied,
           COALESCE(src.total, 0) AS to_source, COALESCE(own.total, 0) AS to_fee, COALESCE(advanced.total, 0) AS advanced
    FROM fees
    JOIN pay ON pay.account_id = fees.account_id AND pay.paid_on < fees.fee_date
    LEFT JOIN used ON used.payment_id = pay.id
    LEFT JOIN al src ON src.payment_id = pay.id AND src.charge_id = fees.source_charge_id
    LEFT JOIN al own ON own.payment_id = pay.id AND own.charge_id = fees.id
    LEFT JOIN advanced ON advanced.fee_id = fees.id AND advanced.payment_id = pay.id
    LEFT JOIN first_source fs ON fs.fee_id = fees.id
    -- Un pago cargado antes de que la cuota tuviera algo cubierto, sin nada para ella ni sin aplicar, no puede contar.
    WHERE src.total IS NOT NULL OR own.total IS NOT NULL OR pay.amount_cents > COALESCE(used.total, 0)
      OR pay.created_at > fs.recorded_at),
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
  has_payment AS (SELECT fee_id FROM source GROUP BY fee_id HAVING SUM(total) > 0)
  SELECT fees.id, fees.source_charge_id, fees.open, fees.fee_date::text AS fee_date, fees.source_net::bigint AS source_net,
         has_payment.fee_id IS NOT NULL AS has_payment, i.payment_id, i.created_at AS recorded_at,
         COALESCE(i.unapplied + i.applied, 0)::bigint AS amount_cents,
         COALESCE(i.to_source + i.to_fee, 0)::bigint AS direct,
         COALESCE(GREATEST(i.unapplied + LEAST(i.applied - i.to_source - i.to_fee, c.before) - i.advanced, 0), 0)::bigint AS extra
  FROM fees
  LEFT JOIN has_payment ON has_payment.fee_id = fees.id
  -- Solo los pagos que pueden contar: sin este filtro son miles de filas por cuenta con historia larga.
  LEFT JOIN (intime i JOIN covered c ON c.fee_id = i.fee_id AND c.payment_id = i.payment_id) ON i.fee_id = fees.id
    AND (i.to_source + i.to_fee > 0
      OR GREATEST(i.unapplied + LEAST(i.applied - i.to_source - i.to_fee, c.before) - i.advanced, 0) > 0)
  ORDER BY fees.id, i.created_at, i.payment_id`);

interface Fee {
  id: string;
  sourceChargeId: string;
  open: boolean;
  date: string;
  netCents: bigint;
  hasPayment: boolean;
  payments: Row[];
}

const least = (...values: bigint[]) => values.reduce((min, v) => (v < min ? v : min));

/**
 * Reparte la plata en término entre los recargos: cada peso de un pago justifica uno solo. Primero los que se cubren
 * con lo aplicado a su propia cuota; el resto, por lo que más tiene aplicado y después el más viejo.
 */
function judge(rows: Row[]) {
  const fees = new Map<string, Fee>();
  for (const r of rows) {
    let fee = fees.get(r.id);
    if (!fee) {
      fee = {
        id: r.id, sourceChargeId: r.source_charge_id, open: r.open, date: r.fee_date, netCents: r.source_net,
        hasPayment: r.has_payment, payments: [],
      };
      fees.set(r.id, fee);
    }
    if (r.payment_id) fee.payments.push(r);
  }
  const used = new Map<string, bigint>();
  const inTime = new Set<string>();
  const direct = (f: Fee) => f.payments.reduce((acc, p) => acc + p.direct, 0n);
  const justify = (f: Fee, available: (p: Row) => bigint) => {
    if (inTime.has(f.id) || !f.hasPayment || f.netCents <= 0n) return;
    let missing = f.netCents;
    const draws: [string, bigint][] = [];
    for (const p of f.payments) {
      const taken = least(missing, available(p), p.amount_cents - (used.get(p.payment_id!) ?? 0n));
      if (taken <= 0n) continue;
      draws.push([p.payment_id!, taken]);
      missing -= taken;
    }
    if (missing > 0n) return;
    for (const [paymentId, taken] of draws) used.set(paymentId, (used.get(paymentId) ?? 0n) + taken);
    inTime.add(f.id);
  };
  const ordered = [...fees.values()]
    .map((f) => ({ fee: f, direct: direct(f) }))
    .sort((a, b) => Number(b.direct - a.direct) || a.fee.date.localeCompare(b.fee.date) || a.fee.id.localeCompare(b.fee.id));
  for (const { fee } of ordered) justify(fee, (p) => p.direct);
  for (const { fee } of ordered) justify(fee, (p) => p.direct + p.extra);
  return [...fees.values()].map((f) => ({ ...f, paidInTime: inTime.has(f.id) }));
}

/** Recargos de una cuenta, por id del cargo de recargo. */
export async function accountLateFees(tx: TenantTransaction, organizationId: string, accountId: string) {
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`AND f.account_id = ${accountId}::uuid`);
  return new Map(judge(rows).map((f) => [f.id, { sourceChargeId: f.sourceChargeId, sourcePaidInTime: f.paidInTime }] as const));
}

/**
 * Ids de los recargos a revisar de todo el club: pagados en término y todavía sin anular. Uno que alguien decidió
 * dejar vuelve solo si después se carga un pago que cuenta para él.
 */
export async function lateFeeIdsToReview(tx: TenantTransaction, organizationId: string): Promise<string[]> {
  // Se traen también los anulados de esas cuentas: la plata que justificó uno no justifica otro.
  const rows = await lateFeeRows(tx, organizationId, Prisma.sql`
    AND f.account_id IN (
      SELECT o.account_id FROM charges o LEFT JOIN adj oa ON oa.charge_id = o.id
      WHERE o.organization_id = ${organizationId}::uuid AND o.source_charge_id IS NOT NULL
        AND o.amount_cents > COALESCE(oa.total, 0))`);
  const dismissals = await tx.lateFeeDismissal.findMany({
    where: { organizationId }, orderBy: { createdAt: 'asc' }, select: { chargeId: true, createdAt: true },
  });
  const kept = new Map(dismissals.map((d) => [d.chargeId, d.createdAt]));
  return judge(rows)
    .filter((f) => {
      if (!f.open || !f.paidInTime) return false;
      const since = kept.get(f.id);
      return !since || f.payments.some((p) => p.recorded_at! > since && p.direct + p.extra > 0n);
    })
    .map((f) => f.id);
}

/** «Dejar el recargo»: sale de la lista y del conteo. No toca plata ni cargos. */
export async function keepLateFee(
  tx: TenantTransaction,
  organizationId: string,
  chargeId: string,
  userId: string,
  reason: string | null,
) {
  const charge = await tx.charge.findFirst({ where: { organizationId, id: chargeId, type: 'LATE_FEE' } });
  if (!charge) throw notFound('Recargo inexistente');
  await lockAccount(tx, charge.accountId);
  if (!(await lateFeeIdsToReview(tx, organizationId)).includes(chargeId)) {
    // Repetir el pedido no suma nada.
    if (await tx.lateFeeDismissal.findFirst({ where: { organizationId, chargeId } })) return { chargeId, kept: true };
    throw conflict('Ese recargo no está para revisar');
  }
  await tx.lateFeeDismissal.create({ data: { organizationId, chargeId, userId, reason } });
  await audit(tx, organizationId, {
    userId, entity: 'charge', entityId: chargeId, action: 'late-fee-keep', after: { reason },
  });
  return { chargeId, kept: true };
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
