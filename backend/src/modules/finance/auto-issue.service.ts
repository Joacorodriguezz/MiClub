import type { PrismaClient } from '@prisma/client';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { issueBillingPeriod } from './billing-periods.service';
import { getCollectionRules } from './collection-rules.service';
import { billingModeOf, issueDisciplineFees, planDisciplineFees, usesDisciplines } from './discipline-billing.service';
import { EMISSION_MARK } from './emission-marks';
import { previewFees } from './fees.service';
import type { Unpriced } from './fresh-fees';

/** Cuentas por transacción: una emisión grande no puede pasar los 60 s. */
export const AUTO_ISSUE_BATCH = 500;
const TIMEOUT_MS = 60_000;
/** Si el vencimiento del mes ya pasó, quien recibe la cuota ahora tiene estos días: no nace vencida. */
const GRACE_DAYS = 7;

const pad = (n: number) => String(n).padStart(2, '0');

/** El mes en curso (hora de Argentina): qué falta emitir y a quién no se le puede calcular. */
async function currentMonth(tx: TenantTransaction, organizationId: string, today: string) {
  const [year, month] = today.split('-').map(Number) as [number, number];
  const period = await tx.billingPeriod.findFirst({ where: { organizationId, year, month } });
  const { dueDay } = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { dueDay: true } });
  const dueDate = period?.dueDate ?? parseDateOnly(`${year}-${pad(month)}-${pad(dueDay)}`, 'vencimiento');
  const target = period?.id ?? { id: null, year, month, dueDate };
  const disciplines = period
    ? (await billingModeOf(tx, organizationId, period.id)) === 'DISCIPLINES'
    : await usesDisciplines(tx, organizationId);
  let accountIds: string[];
  let pending: number;
  let unpriced: Unpriced[];
  if (disciplines) {
    const plan = await planDisciplineFees(tx, organizationId, target);
    accountIds = [...new Set(plan.items.map((i) => i.accountId))];
    pending = plan.items.length;
    unpriced = plan.unpriced;
  } else {
    const preview = await previewFees(tx, organizationId, target);
    unpriced = preview.unpriced;
    // La cuota es una por cuenta: sin un precio se emitiría de menos, así que la cuenta entera espera.
    const blocked = new Set(unpriced.map((u) => u.accountId));
    const ready = preview.items.filter((i) => !blocked.has(i.accountId));
    accountIds = [...new Set(ready.map((i) => i.accountId))];
    pending = ready.length;
  }
  return { year, month, period, dueDate, disciplines, accountIds, pending, unpriced };
}

/** Sale sola recién cuando el club ya emitió una vez: la primera la confirma una persona viendo el resumen. */
const hasIssued = async (tx: TenantTransaction, organizationId: string) =>
  (await tx.billingPeriod.findFirst({ where: { organizationId, status: { not: 'OPEN' } }, select: { id: true } })) !== null;

function chargeDueDate(periodDueDate: Date, today: string): Date {
  const base = parseDateOnly(today, 'hoy');
  if (periodDueDate >= base) return periodDueDate;
  base.setUTCDate(base.getUTCDate() + GRACE_DAYS);
  return base;
}

/**
 * Trabajo `finance.auto-issue`: emite lo que falte del mes en curso, con las mismas funciones que la emisión manual. No
 * hace nada en un club que nunca emitió.
 * Nunca un mes pasado. Repetirlo, o correrlo a la vez que otro o que la emisión manual, no duplica: el período se
 * bloquea y hay una cuota por cuenta (o inscripción) y mes. Un mes sin nada que cobrar no crea período.
 */
export async function autoIssue(
  client: PrismaClient, organizationId: string, now: Date = new Date(), batch = AUTO_ISSUE_BATCH,
): Promise<void> {
  const today = todayInArgentina(now);
  const run = <T>(fn: (tx: TenantTransaction) => Promise<T>) => withTenant(organizationId, fn, client, { timeoutMs: TIMEOUT_MS });

  const found = await run(async (tx) => {
    const { autoIssue: rule } = await getCollectionRules(tx, organizationId);
    if (!rule.enabled || Number(today.slice(8)) < rule.day || !(await hasIssued(tx, organizationId))) return null;
    const month = await currentMonth(tx, organizationId, today);
    if (month.period?.status === 'CLOSED' || month.accountIds.length === 0) return null;
    if (month.period) return { ...month, periodId: month.period.id };
    // Otro trabajo, o alguien a mano, puede estar creándolo: el índice único decide.
    const { count } = await tx.billingPeriod.createMany({
      data: [{ organizationId, year: month.year, month: month.month, dueDate: month.dueDate }], skipDuplicates: true,
    });
    const period = await tx.billingPeriod.findFirstOrThrow({ where: { organizationId, year: month.year, month: month.month } });
    if (count > 0) {
      await audit(tx, organizationId, {
        userId: null, entity: 'billing_period', entityId: period.id, action: 'create', after: { ...period, automatic: true },
      });
    }
    return { ...month, periodId: period.id, dueDate: period.dueDate };
  });
  if (!found) return;

  const { periodId, accountIds, disciplines } = found;
  const due = chargeDueDate(found.dueDate, today);
  for (let i = 0; i < accountIds.length; i += batch) {
    const slice = new Set(accountIds.slice(i, i + batch));
    await run(async (tx) => {
      if (disciplines) {
        await issueDisciplineFees(tx, organizationId, periodId, null, null, { accountIds: slice, chargeDueDate: due });
        return;
      }
      // El lock va antes del cálculo, como en la emisión manual.
      await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR NO KEY UPDATE`;
      const preview = await previewFees(tx, organizationId, periodId);
      const blocked = new Set(preview.unpriced.map((u) => u.accountId));
      const items = preview.items.filter((item) => slice.has(item.accountId) && !blocked.has(item.accountId));
      if (items.length === 0) return;
      const result = await issueBillingPeriod(tx, organizationId, periodId, items, null, due);
      if (result.createdCount > 0) {
        await audit(tx, organizationId, {
          userId: null, entity: 'billing_period', entityId: periodId, action: 'issue',
          after: { createdCount: result.createdCount, totalCents: items.reduce((acc, x) => acc + x.amountCents, 0n), automatic: true },
        });
      }
    });
  }
}

/** Para la pantalla de Cuotas: cuándo salen las próximas, qué salió este mes y a quién no se le pudo cobrar. */
export async function autoIssueStatus(tx: TenantTransaction, organizationId: string, now: Date = new Date()) {
  const today = todayInArgentina(now);
  const { autoIssue: rule } = await getCollectionRules(tx, organizationId);
  const { year, month, period, dueDate, pending, unpriced } = await currentMonth(tx, organizationId, today);
  const waiting = Number(today.slice(8)) < rule.day;
  const started = await hasIssued(tx, organizationId);
  const pendingCount = rule.enabled && started && !waiting && period?.status !== 'CLOSED' ? pending : 0;
  // Con cuotas del mes todavía por salir, las próximas son las de este mes.
  const next = waiting || pendingCount > 0 ? { year, month } : { year: month === 12 ? year + 1 : year, month: (month % 12) + 1 };
  const last = period && await tx.auditLog.findFirst({
    where: { organizationId, entity: 'billing_period', entityId: period.id, action: EMISSION_MARK, userId: null },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true },
  });
  // El vencimiento corrido: el de las cuotas de este mes que ya salieron tarde, o el que van a tener las que faltan.
  const late = period && await tx.charge.findFirst({
    where: { organizationId, billingPeriodId: period.id, type: 'FEE', dueDate: { gt: period.dueDate } },
    orderBy: { dueDate: 'desc' }, select: { dueDate: true },
  });
  const upcoming = pendingCount > 0 ? chargeDueDate(dueDate, today) : dueDate;
  const lateDueDate = upcoming > dueDate ? upcoming : late?.dueDate ?? null;

  return {
    enabled: rule.enabled,
    day: rule.day,
    /** El club ya emitió alguna vez: desde ahí salen solas. */
    started,
    nextDate: rule.enabled && started ? `${next.year}-${pad(next.month)}-${pad(rule.day)}` : null,
    month: {
      year, month,
      issuedCount: period ? await tx.charge.count({ where: { organizationId, billingPeriodId: period.id, type: 'FEE' } }) : 0,
      lastAutomaticAt: last?.createdAt.toISOString() ?? null,
      /** Cuotas de este mes que van a salir en la próxima pasada. */
      pendingCount,
      /** Con qué vencimiento salen (o salieron) las que se emiten pasado el del mes. */
      lateDueDate: lateDueDate && formatDateOnly(lateDueDate),
      /** Ya pasó el día elegido y lo único que frena a alguien es un precio: sale solo al cargarlo. */
      waitingForPrice: rule.enabled && started && !waiting && period?.status !== 'CLOSED' && pendingCount === 0 && unpriced.length > 0,
    },
    blocked: unpriced.map((u) => ({ accountId: u.accountId, personName: u.personName, reason: `Falta el precio de ${u.label.replace(' · ', ', ')}` })),
  };
}
