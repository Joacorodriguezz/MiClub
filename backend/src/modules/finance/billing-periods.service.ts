import type { BillingPeriod } from '@prisma/client';
import { analyzeAfterBulk } from '../../infrastructure/database/stats';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { conflict, isUniqueViolation, notFound } from '../../shared/errors/http-error';
import { accountsWithCredit } from './balances.service';
import { allocateOpenBalances } from './ledger.service';

/**
 * Rango de años de un período. Tiene que coincidir con el CHECK
 * `billing_periods_year_check` de la migración `finance_ledger`.
 */
export const PERIOD_YEAR_MIN = 2000;
export const PERIOD_YEAR_MAX = 2100;

export interface NewBillingPeriod {
  year: number;
  month: number;
  dueDate: Date;
}

export async function createBillingPeriod(
  tx: TenantTransaction,
  organizationId: string,
  input: NewBillingPeriod,
): Promise<BillingPeriod> {
  try {
    return await tx.billingPeriod.create({ data: { organizationId, ...input } });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict(`Ya existe el período ${input.month}/${input.year}`);
    }
    throw err;
  }
}

/** Año y mes de un período del club, o `null` si no existe (o es de otro club). */
export function findBillingPeriodSummary(
  tx: TenantTransaction,
  organizationId: string,
  periodId: string,
): Promise<{ year: number; month: number } | null> {
  return tx.billingPeriod.findFirst({
    where: { id: periodId, organizationId },
    select: { year: true, month: true },
  });
}

/** Concepto por defecto de una cuota: "Cuota MM/YYYY" (sin período, "Cuota"). */
export function defaultChargeConcept(period: { year: number; month: number } | null): string {
  return `Cuota ${period ? `${String(period.month).padStart(2, '0')}/${period.year}` : ''}`.trim();
}

export function listBillingPeriods(
  tx: TenantTransaction,
  organizationId: string,
): Promise<BillingPeriod[]> {
  return tx.billingPeriod.findMany({
    where: { organizationId },
    orderBy: [{ year: 'desc' }, { month: 'desc' }],
  });
}

/** Cargo de cuota a emitir para una cuenta. */
export interface ChargeToIssue {
  accountId: string;
  amountCents: bigint;
  concept: string;
}

export interface IssueResult {
  period: BillingPeriod;
  createdCount: number;
  skippedCount: number;
  allocatedCount: number;
}

/**
 * Emite las cuotas de un período. Idempotente: un cargo por cuenta, período y
 * tipo (índice único). Reintentar no duplica: los existentes se saltean, y se
 * puede volver a llamar para sumar cuentas que faltaron.
 *
 * El monto de cada cuota lo decide quien llama: la API lo calcula desde el padrón
 * con `previewFees`.
 *
 * Al terminar, aplica el saldo a favor que tuvieran las cuentas.
 */
export async function issueBillingPeriod(
  tx: TenantTransaction,
  organizationId: string,
  periodId: string,
  items: ChargeToIssue[],
  issuedByUserId: string | null,
): Promise<IssueResult> {
  await tx.$queryRaw`SELECT id FROM billing_periods WHERE id = ${periodId}::uuid AND organization_id = ${organizationId}::uuid FOR NO KEY UPDATE`;
  const period = await tx.billingPeriod.findFirst({ where: { id: periodId, organizationId } });
  if (!period) {
    throw notFound('Período inexistente');
  }
  if (period.status === 'CLOSED') {
    throw conflict('El período está cerrado: no se pueden emitir cargos');
  }

  const accountIds = items.map((item) => item.accountId);
  await tx.$queryRaw`SELECT 1 AS locked FROM app_lock_ledger_accounts(${accountIds}::uuid[])`;
  const { count } = await tx.charge.createMany({
    data: items.map((item) => ({
      organizationId,
      accountId: item.accountId,
      billingPeriodId: period.id,
      type: 'FEE' as const,
      concept: item.concept,
      amountCents: item.amountCents,
      dueDate: period.dueDate,
      createdByUserId: issuedByUserId,
    })),
    skipDuplicates: true,
  });

  const issuedPeriod =
    period.status === 'OPEN'
      ? await tx.billingPeriod.update({
          where: { id: period.id, organizationId },
          data: { status: 'ISSUED', issuedAt: new Date(), issuedByUserId },
        })
      : period;

  // Una consulta para saber qué cuentas tienen dinero sin aplicar y un bloque para
  // repartirlo: no una ronda de consultas por cuenta.
  const allocations = await allocateOpenBalances(
    tx,
    organizationId,
    await accountsWithCredit(tx, organizationId, accountIds),
  );
  await analyzeAfterBulk(tx, count);

  return {
    period: issuedPeriod,
    createdCount: count,
    skippedCount: items.length - count,
    allocatedCount: allocations.length,
  };
}
