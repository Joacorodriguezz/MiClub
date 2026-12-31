import type { CollectionRules } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import type { JoinProration } from './proration';

/**
 * Reglas de cobro por club: recargo por mora, alta a mitad de mes y carga de extractos. Sin fila rigen los valores por defecto
 * (recargo apagado, mes completo). Cada cambio queda en `audit_logs` con el antes y el después.
 */

export interface LateFeeInput {
  enabled: boolean;
  type?: 'FIXED' | 'PERCENT' | null;
  fixedCents?: bigint | null;
  percentBp?: number | null;
  daysAfterDue?: number | null;
}

export interface CollectionRulesInput {
  lateFee?: LateFeeInput;
  joinProration?: JoinProration;
  freezeAdvancePrice?: boolean;
  autoIssue?: { enabled: boolean; day: number };
  transfersEnabled?: boolean;
}

export function serializeRules(rules: CollectionRules | null) {
  return {
    lateFee: {
      enabled: rules?.lateFeeEnabled ?? false,
      type: rules?.lateFeeKind ?? null,
      fixedCents: rules?.lateFeeFixedCents ?? null,
      percentBp: rules?.lateFeePercentBp ?? null,
      daysAfterDue: rules?.lateFeeDays ?? null,
      /** Desde qué vencimiento alcanza el recargo. Null si está apagado. */
      enabledOn: rules?.lateFeeEnabled ? formatDateOnly(rules.lateFeeEnabledOn!) : null,
    },
    joinProration: (rules?.joinProration ?? 'FULL_MONTH') as JoinProration,
    /** Una cuota adelantada respeta el precio pagado. Vale la regla vigente al pagar. */
    freezeAdvancePrice: rules?.freezeAdvancePrice ?? true,
    /** Las cuotas salen solas desde ese día de cada mes. */
    autoIssue: { enabled: rules?.autoIssueEnabled ?? true, day: rules?.autoIssueDay ?? 1 },
    transfersEnabled: rules?.transfersEnabled ?? false,
  };
}

export const getCollectionRules = async (tx: TenantTransaction, organizationId: string) =>
  serializeRules(await tx.collectionRules.findUnique({ where: { organizationId } }));

export const getJoinProration = async (tx: TenantTransaction, organizationId: string): Promise<JoinProration> =>
  (await getCollectionRules(tx, organizationId)).joinProration;

/** Adelantos todavía sin emitir, por mes, según conserven o no el precio pagado: a cuáles no alcanza un cambio de la regla. */
export async function pendingAdvancePrices(tx: TenantTransaction, organizationId: string) {
  const groups = await tx.paymentAdvance.groupBy({
    by: ['year', 'month', 'freezePrice'],
    where: { organizationId, settlement: { is: null }, release: { is: null }, payment: { reversal: null } },
    _count: { _all: true },
    orderBy: [{ year: 'asc' }, { month: 'asc' }],
  });
  const months = new Map<string, { year: number; month: number; keepPrice: number; payDifference: number }>();
  for (const { year, month, freezePrice, _count } of groups) {
    const key = `${year}-${month}`;
    const entry = months.get(key) ?? { year, month, keepPrice: 0, payDifference: 0 };
    entry[freezePrice ? 'keepPrice' : 'payDifference'] += _count._all;
    months.set(key, entry);
  }
  const total = (k: 'keepPrice' | 'payDifference') => [...months.values()].reduce((acc, m) => acc + m[k], 0);
  return { keepPrice: total('keepPrice'), payDifference: total('payDifference'), months: [...months.values()] };
}

/** Columnas del recargo. `previousEnabledOn` se conserva mientras siga encendido: cambiar el monto no lo mueve. */
function lateFeeColumns(input: LateFeeInput, previousEnabledOn: Date | null, today: string) {
  const kind = input.type ?? null;
  if (input.enabled) {
    if (!kind) throw badRequest('Recargo por mora: elegí monto fijo o porcentaje');
    if (kind === 'FIXED' && !input.fixedCents) throw badRequest('Importe del recargo: es obligatorio');
    if (kind === 'PERCENT' && !input.percentBp) throw badRequest('Porcentaje del recargo: es obligatorio');
    if (!input.daysAfterDue) throw badRequest('Días después del vencimiento: es obligatorio');
  }
  return {
    lateFeeEnabled: input.enabled,
    lateFeeKind: kind,
    lateFeeFixedCents: kind === 'FIXED' ? (input.fixedCents ?? null) : null,
    lateFeePercentBp: kind === 'PERCENT' ? (input.percentBp ?? null) : null,
    lateFeeDays: input.daysAfterDue ?? null,
    lateFeeEnabledOn: input.enabled ? (previousEnabledOn ?? parseDateOnly(today, 'today')) : null,
  };
}

/** Si el congelado estaba encendido en ese momento: lo dice el primer cambio posterior de las reglas. */
export async function freezeRuleAt(tx: TenantTransaction, organizationId: string, at: Date): Promise<boolean> {
  const change = await tx.auditLog.findFirst({
    where: { organizationId, entity: 'collection_rules', createdAt: { gt: at } }, orderBy: { createdAt: 'asc' }, select: { before: true },
  });
  if (change) return (change.before as { freezeAdvancePrice?: boolean } | null)?.freezeAdvancePrice ?? true;
  return (await getCollectionRules(tx, organizationId)).freezeAdvancePrice;
}

export async function updateCollectionRules(
  tx: TenantTransaction,
  organizationId: string,
  input: CollectionRulesInput,
  userId: string,
  today: string = todayInArgentina(),
) {
  // Serializa dos cambios simultáneos del mismo club.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`rules:${organizationId}`}, 0))`;
  const before = await tx.collectionRules.findUnique({ where: { organizationId } });
  const data = {
    ...(input.lateFee
      ? lateFeeColumns(input.lateFee, before?.lateFeeEnabled ? before.lateFeeEnabledOn : null, today)
      : {}),
    ...(input.joinProration ? { joinProration: input.joinProration } : {}),
    ...(input.freezeAdvancePrice === undefined ? {} : { freezeAdvancePrice: input.freezeAdvancePrice }),
    ...(input.autoIssue ? { autoIssueEnabled: input.autoIssue.enabled, autoIssueDay: input.autoIssue.day } : {}),
    ...(input.transfersEnabled === undefined ? {} : { transfersEnabled: input.transfersEnabled }),
    updatedByUserId: userId,
  };
  const after = await tx.collectionRules.upsert({
    where: { organizationId }, create: { organizationId, ...data }, update: data,
  });
  await audit(tx, organizationId, {
    userId, entity: 'collection_rules', entityId: organizationId, action: 'update',
    before: serializeRules(before), after: serializeRules(after),
  });
  return serializeRules(after);
}
