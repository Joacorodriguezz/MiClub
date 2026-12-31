import { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { ORGANIZATION_TIME_ZONE } from '../../shared/utils/dates';

/**
 * Fragmentos de SQL comunes de la cobranza derivada del ledger (regla 1). Nada de esto se guarda: lo que
 * debe un cargo es importe − ajustes − aplicaciones de pagos no revertidos (la misma cuenta que
 * `app_charge_outstanding`).
 */

const TZ = Prisma.raw(`'${ORGANIZATION_TIME_ZONE}'`);

/** `timestamptz` → fecha (`date`) en hora de Argentina, sin depender de la zona de la sesión de la base. */
export const arDate = (column: Prisma.Sql) => Prisma.sql`((${column}) AT TIME ZONE ${TZ})::date`;

/**
 * Cargos del club con lo que se pagó y lo que falta. Ajustes y aplicaciones se agregan UNA vez por club y
 * se unen por cargo (hash join). Ver `withHashJoins`.
 */
export const chargeLedger = (organizationId: string, extra: Prisma.Sql = Prisma.empty, accountIds: string[] | null = null) => {
  // Con una lista de cuentas (una página de resultados) los agregados se acotan a sus cargos en vez de recorrer el club entero.
  const scopedTo = (column: string) => accountIds
    ? Prisma.sql`AND ${Prisma.raw(column)} IN (SELECT id FROM charges WHERE organization_id = ${organizationId}::uuid AND account_id = ANY(${accountIds}::uuid[]))`
    : Prisma.empty;
  const scoped = scopedTo('charge_id');
  const scopedPa = scopedTo('pa.charge_id');
  return Prisma.sql`
  SELECT c.id, c.account_id, c.person_id, c.enrollment_id, c.discipline_id, c.billing_period_id, c.due_date, c.type,
         -- Un recargo pertenece al mes de la cuota que lo originó, no al del día en que se aplicó.
         CASE WHEN c.source_charge_id IS NULL THEN c.due_date ELSE (SELECT s.due_date FROM charges s
           WHERE s.organization_id = c.organization_id AND s.id = c.source_charge_id) END AS month_date,
         c.amount_cents - COALESCE(d.total, 0) AS net,
         COALESCE(a.total, 0) AS paid,
         c.amount_cents - COALESCE(d.total, 0) - COALESCE(a.total, 0) AS outstanding
  FROM charges c
  LEFT JOIN (SELECT charge_id, SUM(amount_cents) AS total FROM charge_adjustments
             WHERE organization_id = ${organizationId}::uuid ${scoped} GROUP BY charge_id) d ON d.charge_id = c.id
  LEFT JOIN (SELECT pa.charge_id, SUM(pa.amount_cents) AS total FROM payment_allocations pa
             WHERE pa.organization_id = ${organizationId}::uuid ${scopedPa}
               AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)
             GROUP BY pa.charge_id) a ON a.charge_id = c.id
  WHERE c.organization_id = ${organizationId}::uuid ${extra}`;
};

/**
 * Corre `fn` sin loops anidados. Estas consultas cruzan agregados de todo el club contra los cargos: con las
 * estadísticas al día el planificador usa hash joins (decenas de ms), pero justo después de una importación, de
 * una emisión masiva o del seed no hay estadísticas, estima 1 fila de cada lado, elige un loop anidado y
 * recalcula el agregado completo por cada cargo: segundos con 1.800 socios y minutos con 5.000. Apagar el loop
 * anidado hace que el plan sea el bueno con o sin estadísticas. Vale para el resto de la transacción de la
 * consulta (la API abre una por pedido); se vuelve a prender al terminar.
 *
 * También apaga el JIT: un nodo de loop anidado inevitable (un LATERAL) suma el costo de penalidad de
 * `enable_nestloop = off` al plan, el costo total supera `jit_above_cost` y Postgres gasta ~700 ms compilando
 * una consulta que ejecuta en 25 ms.
 */
export async function withHashJoins<T>(tx: TenantTransaction, fn: () => Promise<T>): Promise<T> {
  const [before] = await tx.$queryRaw<{ nestloop: string; jit: string }[]>`
    SELECT current_setting('enable_nestloop') AS nestloop, current_setting('jit') AS jit`;
  // Siempre locales a la transacción (`set_config(..., true)`): la conexión vuelve al pool como estaba.
  await tx.$executeRaw`SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)`;
  try {
    return await fn();
  } finally {
    // Si la consulta abortó la transacción esto también falla: no tiene que tapar el error original.
    await tx.$executeRaw`SELECT set_config('enable_nestloop', ${before!.nestloop}, true), set_config('jit', ${before!.jit}, true)`
      .catch(() => undefined);
  }
}

/** Escapa `%`, `_` y `\` de un texto que va dentro de un `LIKE`. */
export const likeOf = (word: string) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

/** Comparación sin tildes ni mayúsculas. */
export const plain = (column: Prisma.Sql, like: string) =>
  Prisma.sql`translate(lower(${column}), 'áéíóúüñ', 'aeiouun') LIKE translate(lower(${like}), 'áéíóúüñ', 'aeiouun')`;

/**
 * Última promesa de pago de cada cuenta y su estado, DERIVADO de los pagos (nada se guarda):
 *
 *  - CUMPLIDA (`FULFILLED`): desde que se registró la promesa la cuenta recibió pagos no revertidos por al menos
 *    lo prometido. Si se conoce la hora del pago, tiene que ser posterior a la promesa (o un pago registrado después
 *    de ella y fechado en el momento de registrarlo, así una diferencia de reloj entre la API y la base no lo deja
 *    afuera). Si solo se conoce la fecha (una transferencia, o un pago cargado a mano con fecha pasada: llevan las
 *    12:00 de Argentina justas), alcanza con que sea del mismo día de la promesa o posterior.
 *  - VENCIDA (`OVERDUE`): no se cumplió y la fecha prometida ya pasó (la fecha de hoy todavía es plazo).
 *  - PENDIENTE (`PENDING`): no se cumplió y todavía hay plazo.
 *
 * Una promesa nueva reemplaza a la anterior: solo cuenta la última. Revertir el pago que la cumplía la reabre.
 */
export const latestPromises = (organizationId: string, today: string, accountFilter: Prisma.Sql = Prisma.empty) => Prisma.sql`
  SELECT lp.account_id, lp.id AS promise_id, lp.promised_on, lp.amount_cents, lp.created_at, COALESCE(pp.paid, 0) AS paid_since,
         CASE WHEN COALESCE(pp.paid, 0) >= lp.amount_cents THEN 'FULFILLED'
              WHEN lp.promised_on < ${today}::date THEN 'OVERDUE'
              ELSE 'PENDING' END AS status
  FROM (SELECT DISTINCT ON (account_id) id, organization_id, account_id, promised_on, amount_cents, created_at
        FROM payment_promises WHERE organization_id = ${organizationId}::uuid ${accountFilter}
        ORDER BY account_id, created_at DESC, id DESC) lp
  LEFT JOIN LATERAL (
    SELECT SUM(p.amount_cents) AS paid FROM payments p
    WHERE p.organization_id = lp.organization_id AND p.account_id = lp.account_id
      AND (p.paid_at >= lp.created_at OR (p.created_at > lp.created_at AND p.paid_at > p.created_at - interval '1 minute')
           OR ((p.paid_at AT TIME ZONE ${TZ})::time = TIME '12:00' AND ${arDate(Prisma.sql`p.paid_at`)} = ${arDate(Prisma.sql`lp.created_at`)}))
      AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)) pp ON true`;

/**
 * A quién se le atribuye lo que es de la cuenta y no de una persona: si es la única, a ella; si no, el mismo criterio
 * del carnet (`accountHolder`): el titular adulto o el adulto de más edad, nunca un menor. Sin fila, no se sabe.
 */
export const accountHolders = (organizationId: string, today: string) => Prisma.sql`
  SELECT DISTINCT ON (m.account_id) m.account_id, m.id AS person_id
  FROM (SELECT q.id, q.account_id, q.status, q.birth_date,
               count(*) OVER (PARTITION BY q.account_id) AS everyone,
               count(*) FILTER (WHERE q.status <> 'INACTIVE') OVER (PARTITION BY q.account_id) AS current,
               EXISTS (SELECT 1 FROM person_user_links k WHERE k.organization_id = q.organization_id AND k.person_id = q.id
                         AND k.relation = 'TITULAR' AND k.revoked_at IS NULL) AS titular
        FROM people q WHERE q.organization_id = ${organizationId}::uuid) m
  WHERE m.everyone = 1 OR (m.status <> 'INACTIVE' AND (m.current = 1 OR m.birth_date <= ${`${Number(today.slice(0, 4)) - 18}${today.slice(4)}`}::date))
  ORDER BY m.account_id, m.titular DESC, m.birth_date, m.id`;

/** Último aviso de cada cuenta. */
export const lastNotices = (organizationId: string, accountFilter: Prisma.Sql = Prisma.empty) => Prisma.sql`
  SELECT DISTINCT ON (account_id) id AS notice_id, account_id, channel, created_by_user_id, created_at
  FROM collection_notices WHERE organization_id = ${organizationId}::uuid ${accountFilter}
  ORDER BY account_id, created_at DESC, id DESC`;
