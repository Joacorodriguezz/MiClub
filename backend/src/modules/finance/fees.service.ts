import type { ChargeAdjustmentType } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { requireAccount } from '../people/people.service';
import { billsInMonth } from './billing-months';
import { type ChargeToIssue, defaultChargeConcept } from './billing-periods.service';
import { allocateOpenBalance, lockAccount } from './ledger.service';

export interface FeePreview {
  /** Cuotas nuevas que generaría la emisión. */
  items: (ChargeToIssue & { accountName: string })[];
  totalCents: bigint;
  alreadyIssuedCount: number;
  /** Cuentas cuya cuota da 0 (categorías exentas). */
  exemptCount: number;
  /** Socios activos que ingresaron después de ese mes: no se les cobra. */
  joinedLaterCount: number;
  /** Categorías con socios activos y sin precio: bloquean la emisión. */
  categoriesWithoutPrice: string[];
}

/**
 * Calcula la cuota de cada cuenta desde el padrón: suma el precio de la categoría de
 * cada socio activo que ingresó hasta el fin del período. El precio es el vigente al
 * vencimiento; si la categoría todavía no tenía precio a esa fecha, el primero cargado.
 *
 * Sin prorrateo por alta a mitad de mes: es una decisión abierta del doc 02.
 */
export async function previewFees(
  tx: TenantTransaction,
  organizationId: string,
  periodId: string,
): Promise<FeePreview> {
  const period = await tx.billingPeriod.findFirst({ where: { organizationId, id: periodId } });
  if (!period) throw notFound('Período inexistente');
  const dueDate = formatDateOnly(period.dueDate);
  const lastDay = new Date(Date.UTC(period.year, period.month, 0));

  const [people, prices, issued, joinedLaterCount] = await Promise.all([
    tx.person.findMany({
      where: { organizationId, status: 'ACTIVE', joinedOn: { lte: lastDay }, account: { deletedAt: null } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      select: {
        accountId: true, firstName: true, categoryId: true,
        account: { select: { name: true } }, category: { select: { name: true } },
      },
    }),
    // Solo la cuota social (sin disciplina): el precio de cada disciplina lo usa la emisión por disciplinas.
    tx.$queryRaw<{ category_id: string; amount_cents: bigint; billing_months: number[] | null }[]>`
      SELECT DISTINCT ON (category_id) category_id, amount_cents, billing_months FROM category_prices
      WHERE organization_id = ${organizationId}::uuid AND discipline_id IS NULL
      ORDER BY category_id, (valid_from <= ${dueDate}::date) DESC,
               CASE WHEN valid_from <= ${dueDate}::date THEN valid_from END DESC,
               valid_from ASC, created_at DESC`,
    tx.charge.findMany({
      where: { organizationId, billingPeriodId: periodId, type: 'FEE' },
      select: { accountId: true },
    }),
    tx.person.count({
      where: { organizationId, status: 'ACTIVE', joinedOn: { gt: lastDay }, account: { deletedAt: null } },
    }),
  ]);

  // Un precio con meses de cobro que no incluyen este período no genera cuota (no es un precio faltante).
  const priceOf = new Map(prices.map((p) => [p.category_id, billsInMonth(p.billing_months, period.month) ? p.amount_cents : 0n]));
  const alreadyIssued = new Set(issued.map((c) => c.accountId));
  const missing = new Set<string>();
  const byAccount = new Map<string, { accountName: string; names: string[]; amountCents: bigint }>();
  for (const p of people) {
    const amount = priceOf.get(p.categoryId);
    if (amount === undefined) missing.add(p.category.name);
    const entry = byAccount.get(p.accountId) ?? { accountName: p.account.name, names: [], amountCents: 0n };
    if (amount) {
      entry.amountCents += amount;
      entry.names.push(p.firstName);
    }
    byAccount.set(p.accountId, entry);
  }

  const label = defaultChargeConcept(period);
  const items: FeePreview['items'] = [];
  let exemptCount = 0;
  for (const [accountId, { accountName, names, amountCents }] of byAccount) {
    if (alreadyIssued.has(accountId)) continue;
    if (amountCents === 0n) {
      exemptCount += 1;
      continue;
    }
    items.push({ accountId, accountName, amountCents, concept: names.length > 1 ? `${label} (${names.join(', ')})` : label });
  }
  items.sort((a, b) => a.accountName.localeCompare(b.accountName, 'es'));
  return {
    items,
    totalCents: items.reduce((acc, item) => acc + item.amountCents, 0n),
    alreadyIssuedCount: alreadyIssued.size,
    exemptCount,
    joinedLaterCount,
    categoriesWithoutPrice: [...missing].sort(),
  };
}

/** Cargo suelto: matrícula o cuota extraordinaria. */
export async function createCharge(
  tx: TenantTransaction,
  organizationId: string,
  input: {
    accountId: string; type: 'REGISTRATION' | 'EXTRAORDINARY'; concept: string; amountCents: bigint; dueDate: Date;
  },
  userId: string,
) {
  await requireAccount(tx, organizationId, input.accountId);
  await lockAccount(tx, input.accountId);
  const charge = await tx.charge.create({ data: { organizationId, ...input, createdByUserId: userId } });
  await audit(tx, organizationId, { userId, entity: 'charge', entityId: charge.id, action: 'create', after: charge });
  await allocateOpenBalance(tx, organizationId, input.accountId);
  return { id: charge.id };
}

/**
 * Bonifica o anula lo que falta pagar de un cargo con un contraasiento. El cargo
 * original no cambia. Lo ya pagado no se toca: para eso se revierte el pago.
 */
export async function adjustCharge(
  tx: TenantTransaction,
  organizationId: string,
  chargeId: string,
  input: { type: ChargeAdjustmentType; amountCents?: bigint; reason: string },
  userId: string,
) {
  const charge = await tx.charge.findFirst({ where: { organizationId, id: chargeId } });
  if (!charge) throw notFound('Cargo inexistente');
  await lockAccount(tx, charge.accountId);
  const [row] = await tx.$queryRaw<{ outstanding: bigint }[]>`
    SELECT app_charge_outstanding(${organizationId}::uuid, ${chargeId}::uuid) AS outstanding`;
  const outstanding = row?.outstanding ?? 0n;
  if (outstanding <= 0n) throw conflict('El cargo ya no tiene saldo pendiente');
  const amountCents = input.type === 'VOID' ? outstanding : input.amountCents;
  if (!amountCents) throw badRequest('amountCents: es obligatorio en una bonificación');
  if (amountCents > outstanding) throw badRequest('La bonificación supera lo que falta pagar del cargo');
  const adjustment = await tx.chargeAdjustment.create({
    data: { organizationId, chargeId, type: input.type, amountCents, reason: input.reason, userId },
  });
  await audit(tx, organizationId, {
    userId, entity: 'charge', entityId: chargeId, action: input.type === 'VOID' ? 'void' : 'discount', after: adjustment,
  });
  return { id: adjustment.id, amountCents };
}
