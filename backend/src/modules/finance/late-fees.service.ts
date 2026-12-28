import { randomUUID } from 'node:crypto';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { toJson } from '../audit/audit.service';
import { accountsWithCredit } from './balances.service';
import { lateFeeCents, lateFeeDate, type LateFeeValue } from './late-fee';
import { allocateOpenBalances } from './ledger.service';

/**
 * Aplica el recargo por mora de un club (job `finance.late-fees`). Cada recargo es un cargo `LATE_FEE` aparte que
 * apunta a su cuota (`source_charge_id`); la cuota no cambia. Idempotente: hay un índice único por cuota, así que
 * correrlo dos veces o dos corridas a la vez no duplica (además se serializan con el lock de cada cuenta).
 *
 * Solo alcanza a cuotas (`FEE`) que vencen desde el día en que se encendió la regla y a las que todavía les falta
 * pagar algo, contando solo los pagos registrados: una transferencia o un checkout sin confirmar no frenan el recargo.
 */

interface Candidate {
  id: string;
  account_id: string;
  person_id: string | null;
  discipline_id: string | null;
  enrollment_id: string | null;
  billing_period_id: string | null;
  concept: string;
  due_date: Date;
  issued_at: Date;
  outstanding: bigint;
}

/** Cuotas sin recargo, con saldo, cuyo vencimiento es del día de activación en adelante y anterior a hoy. */
const candidates = (tx: TenantTransaction, organizationId: string, enabledOn: string, today: string) =>
  tx.$queryRaw<Candidate[]>`
    SELECT c.id, c.account_id, c.person_id, c.discipline_id, c.enrollment_id, c.billing_period_id, c.concept,
           c.due_date, c.created_at AS issued_at, app_charge_outstanding(c.organization_id, c.id) AS outstanding
    FROM charges c
    WHERE c.organization_id = ${organizationId}::uuid AND c.type = 'FEE'
      AND c.due_date >= ${enabledOn}::date AND c.due_date < ${today}::date
      AND NOT EXISTS (SELECT 1 FROM charges f
                      WHERE f.organization_id = c.organization_id AND f.source_charge_id = c.id)
      AND app_charge_outstanding(c.organization_id, c.id) > 0
    ORDER BY c.due_date, c.id`;

export async function applyLateFees(
  tx: TenantTransaction,
  organizationId: string,
  today: string = todayInArgentina(),
): Promise<{ createdCount: number; totalCents: bigint }> {
  const nothing = { createdCount: 0, totalCents: 0n };
  const rules = await tx.collectionRules.findUnique({ where: { organizationId } });
  if (!rules?.lateFeeEnabled) return nothing;
  const enabledOn = formatDateOnly(rules.lateFeeEnabledOn!);
  const days = rules.lateFeeDays!;
  const value: LateFeeValue = rules.lateFeeKind === 'FIXED'
    ? { type: 'FIXED', fixedCents: rules.lateFeeFixedCents! }
    : { type: 'PERCENT', percentBp: rules.lateFeePercentBp! };
  const dateOf = (c: Candidate) => lateFeeDate(formatDateOnly(c.due_date), todayInArgentina(c.issued_at), days);
  const ready = async () => (await candidates(tx, organizationId, enabledOn, today)).filter((c) => dateOf(c) <= today);

  const first = await ready();
  if (first.length === 0) return nothing;
  const accountIds = [...new Set(first.map((c) => c.account_id))];
  await tx.$queryRaw`SELECT 1 AS locked FROM app_lock_ledger_accounts(${accountIds}::uuid[])`;
  // El saldo a favor se aplica antes: el recargo es sobre lo que de verdad falta.
  await allocateOpenBalances(tx, organizationId, await accountsWithCredit(tx, organizationId, accountIds));
  // Se vuelve a leer con los locks tomados: otra corrida o un pago pueden haber entrado en el medio.
  const locked = new Set(accountIds);
  const fees = (await ready())
    .filter((c) => locked.has(c.account_id))
    .map((c) => ({ source: c, id: randomUUID(), amountCents: lateFeeCents(c.outstanding, value), dueDate: dateOf(c) }))
    .filter((f) => f.amountCents > 0n);
  if (fees.length === 0) return nothing;

  await tx.charge.createMany({
    data: fees.map(({ source, id, amountCents, dueDate }) => ({
      id, organizationId, accountId: source.account_id, billingPeriodId: source.billing_period_id, type: 'LATE_FEE' as const,
      concept: `Recargo por mora · ${source.concept}`, amountCents, dueDate: new Date(`${dueDate}T00:00:00.000Z`),
      personId: source.person_id, disciplineId: source.discipline_id, enrollmentId: source.enrollment_id,
      sourceChargeId: source.id,
    })),
    skipDuplicates: true,
  });
  const created = new Set((await tx.charge.findMany({
    where: { organizationId, id: { in: fees.map((f) => f.id) } }, select: { id: true },
  })).map((c) => c.id));
  const done = fees.filter((f) => created.has(f.id));
  if (done.length > 0) {
    await tx.auditLog.createMany({
      data: done.map((f) => ({
        organizationId, userId: null, entity: 'charge', entityId: f.id, action: 'late-fee',
        after: toJson({
          sourceChargeId: f.source.id, amountCents: f.amountCents, outstandingCents: f.source.outstanding,
          dueDate: f.dueDate,
        }),
      })),
    });
    // Si quedaba saldo a favor (cargado entre medio), cancela el recargo.
    await allocateOpenBalances(tx, organizationId, await accountsWithCredit(tx, organizationId, accountIds));
  }
  return { createdCount: done.length, totalCents: done.reduce((acc, f) => acc + f.amountCents, 0n) };
}
