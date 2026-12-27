import type { AdjustmentKind, ChargeAdjustmentType, PaymentMethod } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { CURRENCY } from '../../shared/utils/money';
import { type AdvanceView, heldByPayment, listAdvances, slotKey } from './advances';
import { compareCharges } from './charge-order';
import {
  allocateFifo,
  allocateFifoByAccount,
  type Allocation,
  chargeStatus,
  type ChargeStatus,
} from './allocation';

/**
 * Ledger de una cuenta: aplicación de pagos y cuenta corriente.
 *
 * Toda función recibe la transacción de `withTenant`: RLS ya limita al club, y
 * además cada query filtra por `organizationId` (regla 3 del CLAUDE.md).
 */

const effectiveAllocations = { where: { payment: { reversal: null } }, select: { amountCents: true } };

const sum = (values: bigint[]) => values.reduce((acc, v) => acc + v, 0n);

/**
 * Serializa las operaciones de dinero sobre una cuenta hasta el fin de la
 * transacción. Usa la misma clave que el trigger `app_check_payment_allocation`.
 */
export async function lockAccount(tx: TenantTransaction, accountId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`ledger:${accountId}`}, 0))`;
}

/**
 * Aplica todo el dinero sin aplicar de cada cuenta a sus cargos abiertos, en
 * orden FIFO. Es idempotente: si no hay saldo a favor o no hay deuda, no hace
 * nada. Se llama después de registrar un pago y después de emitir cargos.
 *
 * Trabaja en bloque: un lock, una lectura de pagos, una de cargos y un insert,
 * sin importar cuántas cuentas sean. Así la emisión de un período no hace varias
 * consultas por cuenta dentro de la transacción.
 */
export async function allocateOpenBalances(
  tx: TenantTransaction,
  organizationId: string,
  accountIds: string[],
): Promise<Allocation[]> {
  const uniqueIds = [...new Set(accountIds)];
  if (uniqueIds.length === 0) return [];

  // Mismas claves que `lockAccount` (y que el trigger de aplicaciones), tomadas en orden por la base.
  await tx.$queryRaw`SELECT 1 AS locked FROM app_lock_ledger_accounts(${uniqueIds}::uuid[])`;

  // Un pago revertido no tiene dinero para aplicar, y sus aplicaciones no cuentan.
  const payments = await tx.payment.findMany({
    where: { organizationId, accountId: { in: uniqueIds }, reversal: null },
    orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, accountId: true, amountCents: true, allocations: effectiveAllocations },
  });
  const accountsWithPayments = [...new Set(payments.map((p) => p.accountId))];
  if (accountsWithPayments.length === 0) return [];

  const charges = (await tx.charge.findMany({
    where: { organizationId, accountId: { in: accountsWithPayments } },
    select: {
      id: true,
      accountId: true,
      dueDate: true,
      createdAt: true,
      concept: true,
      type: true,
      personId: true,
      disciplineId: true,
      billingPeriod: { select: { year: true, month: true } },
      discipline: { select: { name: true } },
      amountCents: true,
      allocations: effectiveAllocations,
      adjustments: { select: { amountCents: true } },
    },
  })).sort(compareCharges);

  const available = new Map(payments.map((p) => [p.id, p.amountCents - sum(p.allocations.map((a) => a.amountCents))]));
  const outstanding = new Map(charges.map((c) => [
    c.id,
    c.amountCents - sum(c.adjustments.map((a) => a.amountCents)) - sum(c.allocations.map((a) => a.amountCents)),
  ]));

  // Primero los adelantos cuya cuota ya se emitió: van a su cuota, y solo a esa.
  const advanced = await settleAdvances(tx, organizationId, payments.map((p) => p.id), charges, available, outstanding);
  const held = await heldByPayment(tx, organizationId, payments.map((p) => p.id));

  const allocations = allocateFifoByAccount(
    payments.map((p) => {
      const free = available.get(p.id)! - (held.get(p.id) ?? 0n);
      return { accountId: p.accountId, id: p.id, availableCents: free > 0n ? free : 0n };
    }),
    charges.map((c) => ({ accountId: c.accountId, id: c.id, outstandingCents: outstanding.get(c.id)! })),
  );

  if (allocations.length > 0) {
    await tx.paymentAllocation.createMany({
      data: allocations.map((a) => ({ organizationId, ...a })),
    });
  }

  return [...advanced, ...allocations];
}

/**
 * Cruza cada adelanto pendiente con su cuota (cuenta, mes y concepto). Aplica lo que se pueda y deja
 * asentado el cruce: lo que no se aplicó queda reservado hasta que alguien decida.
 */
async function settleAdvances(
  tx: TenantTransaction,
  organizationId: string,
  paymentIds: string[],
  charges: {
    id: string; accountId: string; type: string; personId: string | null; disciplineId: string | null;
    billingPeriod: { year: number; month: number } | null;
  }[],
  available: Map<string, bigint>,
  outstanding: Map<string, bigint>,
): Promise<Allocation[]> {
  const pending = await tx.paymentAdvance.findMany({
    where: { organizationId, paymentId: { in: paymentIds }, settlement: { is: null }, release: { is: null } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (pending.length === 0) return [];
  const bySlot = new Map(
    charges
      .filter((c) => c.type === 'FEE' && c.billingPeriod)
      .map((c) => [`${c.accountId}|${slotKey({ ...c.billingPeriod!, personId: c.personId, disciplineId: c.disciplineId })}`, c.id]),
  );
  const allocations: Allocation[] = [];
  const settlements: { advanceId: string; organizationId: string; chargeId: string; appliedCents: bigint }[] = [];
  for (const advance of pending) {
    const chargeId = bySlot.get(`${advance.accountId}|${slotKey(advance)}`);
    if (!chargeId) continue;
    const limits = [advance.amountCents, outstanding.get(chargeId)!, available.get(advance.paymentId)!];
    const applied = limits.reduce((min, v) => (v < min ? v : min));
    const appliedCents = applied > 0n ? applied : 0n;
    if (appliedCents > 0n) {
      allocations.push({ paymentId: advance.paymentId, chargeId, amountCents: appliedCents });
      outstanding.set(chargeId, outstanding.get(chargeId)! - appliedCents);
      available.set(advance.paymentId, available.get(advance.paymentId)! - appliedCents);
    }
    settlements.push({ advanceId: advance.id, organizationId, chargeId, appliedCents });
  }
  if (allocations.length > 0) {
    await tx.paymentAllocation.createMany({ data: allocations.map((a) => ({ organizationId, ...a })) });
  }
  if (settlements.length > 0) await tx.paymentAdvanceSettlement.createMany({ data: settlements });
  return allocations;
}

/**
 * Aplica un pago primero a los cargos elegidos, en ese orden, y lo que sobre por FIFO.
 */
export async function allocateToCharges(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  paymentId: string,
  chargeIds: string[],
): Promise<Allocation[]> {
  await lockAccount(tx, accountId);

  const [charges, payments] = await Promise.all([
    tx.charge.findMany({
      where: { organizationId, accountId, id: { in: chargeIds } },
      select: {
        id: true, dueDate: true, createdAt: true, concept: true, discipline: { select: { name: true } },
        amountCents: true, allocations: effectiveAllocations, adjustments: { select: { amountCents: true } },
      },
    }),
    tx.payment.findMany({
      where: { organizationId, accountId, reversal: null, id: paymentId },
      select: { id: true, amountCents: true, allocations: effectiveAllocations },
    }),
  ]);

  // Lo adelantado no se usa en los cargos elegidos.
  const held = await heldByPayment(tx, organizationId, [paymentId]);
  const chosen = allocateFifo(
    payments.map((p) => {
      const free = p.amountCents - sum(p.allocations.map((a) => a.amountCents)) - (held.get(p.id) ?? 0n);
      return { id: p.id, availableCents: free > 0n ? free : 0n };
    }),
    [...charges].sort(compareCharges).map((c) => ({
      id: c.id,
      outstandingCents:
        c.amountCents - sum(c.adjustments.map((a) => a.amountCents)) - sum(c.allocations.map((a) => a.amountCents)),
    })),
  );
  if (chosen.length > 0) {
    await tx.paymentAllocation.createMany({ data: chosen.map((a) => ({ organizationId, ...a })) });
  }
  return [...chosen, ...(await allocateOpenBalance(tx, organizationId, accountId))];
}

/** Aplica el dinero sin aplicar de una sola cuenta. Ver `allocateOpenBalances`. */
export function allocateOpenBalance(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
): Promise<Allocation[]> {
  return allocateOpenBalances(tx, organizationId, [accountId]);
}

export type AccountStatus = 'UP_TO_DATE' | 'IN_ARREARS';

export interface StatementCharge {
  id: string;
  /** Null en los cargos sueltos (matrícula, extraordinarias). */
  period: { year: number; month: number } | null;
  type: string;
  concept: string;
  amountCents: bigint;
  /** Bonificado o anulado. */
  adjustedCents: bigint;
  adjustments: { type: ChargeAdjustmentType; kind: AdjustmentKind | null; amountCents: bigint; reason: string; createdAt: Date }[];
  /** Socio y disciplina del cargo. Null en los cargos por cuenta y en los sueltos. */
  personId: string | null;
  disciplineId: string | null;
  /**
   * Recargo por mora: la cuota que lo originó y si pagos con fecha anterior al recargo (cargados después) ya la
   * cubrían, para ofrecer anularlo. Solo en la vista del club.
   */
  lateFee?: { sourceChargeId: string; sourcePaidInTime: boolean };
  paidCents: bigint;
  outstandingCents: bigint;
  dueDate: string;
  /** VOIDED: anulado. WAIVED: bonificado por completo. */
  status: ChargeStatus | 'VOIDED' | 'WAIVED';
  overdue: boolean;
}

export interface StatementPayment {
  id: string;
  amountCents: bigint;
  appliedCents: bigint;
  method: PaymentMethod;
  paidAt: Date;
  externalReference: string | null;
  reversal: { userId: string | null; reason: string; createdAt: Date } | null;
}

export interface AccountStatement {
  accountId: string;
  currency: string;
  /** Al día o moroso: derivado, nunca editable (regla 5). */
  status: AccountStatus;
  totals: {
    chargedCents: bigint;
    paidCents: bigint;
    appliedCents: bigint;
    adjustedCents: bigint;
    /** Deuda = cargos − ajustes − aplicaciones de pago (regla 1). */
    debtCents: bigint;
    /** Saldo a favor: dinero recibido que todavía no cancela ningún cargo. */
    creditCents: bigint;
    /** Deuda − saldo a favor. Positivo = la cuenta debe. */
    balanceCents: bigint;
    overdueCents: bigint;
    /** Parte del saldo a favor reservada para cuotas adelantadas. */
    advanceCents: bigint;
  };
  /** Cuotas adelantadas y su estado. */
  advances: AdvanceView[];
  charges: StatementCharge[];
  payments: StatementPayment[];
}

/**
 * Recargos de una cuenta, por id del cargo de recargo. «En término» = los pagos no revertidos con fecha anterior a la
 * del recargo (en hora de Argentina) alcanzan para lo que se cobraba de la cuota.
 */
async function lateFeeSources(tx: TenantTransaction, organizationId: string, accountId: string) {
  const fees = await tx.charge.findMany({
    where: { organizationId, accountId, sourceChargeId: { not: null } },
    select: {
      id: true, sourceChargeId: true, dueDate: true,
      sourceCharge: {
        select: {
          amountCents: true,
          adjustments: { select: { amountCents: true } },
          allocations: { where: { payment: { reversal: null } }, select: { amountCents: true, payment: { select: { paidAt: true } } } },
        },
      },
    },
  });
  return new Map(fees.map((f) => {
    const source = f.sourceCharge!;
    const appliedBefore = sum(source.allocations
      .filter((a) => todayInArgentina(a.payment.paidAt) < formatDateOnly(f.dueDate))
      .map((a) => a.amountCents));
    const net = source.amountCents - sum(source.adjustments.map((a) => a.amountCents));
    return [f.id, { sourceChargeId: f.sourceChargeId!, sourcePaidInTime: appliedBefore >= net }] as const;
  }));
}

/** Cuenta corriente de una cuenta, calculada desde el ledger. */
export async function getAccountStatement(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  today: string = todayInArgentina(),
  /**
   * 'member': lo lee la cuenta del socio (`miclub_member`), que no puede leer quién cargó un cargo ni quién revirtió un
   * pago (permisos por columna, migración member_ledger_column_grants): no se pide `userId` de la reversión.
   */
  view: 'club' | 'member' = 'club',
): Promise<AccountStatement> {
  await lockAccount(tx, accountId);
  const [charges, payments] = await Promise.all([
    tx.charge.findMany({
      where: { organizationId, accountId },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      // Solo las columnas del estado de cuenta: sin `created_by_user_id`, que el socio no puede leer.
      select: {
        id: true, type: true, concept: true, amountCents: true, dueDate: true, personId: true, disciplineId: true,
        billingPeriod: { select: { year: true, month: true } },
        allocations: effectiveAllocations,
        adjustments: {
          orderBy: { createdAt: 'asc' },
          select: { type: true, kind: true, amountCents: true, reason: true, createdAt: true },
        },
      },
    }),
    tx.payment.findMany({
      where: { organizationId, accountId },
      orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      // Solo las columnas del estado de cuenta: el socio lee esto como `miclub_member`, que no ve `notes`,
      // `recorded_by_user_id`, `request_id` ni quién revirtió (permisos por columna, migraciones
      // member_payments_column_grants y member_ledger_column_grants).
      select: {
        id: true, amountCents: true, method: true, paidAt: true, externalReference: true,
        allocations: effectiveAllocations,
        reversal: { select: view === 'member' ? { reason: true, createdAt: true } : { userId: true, reason: true, createdAt: true } },
      },
    }),
  ]);

  const advances = await listAdvances(tx, organizationId, { accountId });
  const lateFees = view === 'club' ? await lateFeeSources(tx, organizationId, accountId) : new Map<string, never>();

  const statementCharges: StatementCharge[] = charges.map((c) => {
    const paidCents = sum(c.allocations.map((a) => a.amountCents));
    const adjustedCents = sum(c.adjustments.map((a) => a.amountCents));
    const netCents = c.amountCents - adjustedCents;
    const outstandingCents = netCents - paidCents;
    const dueDate = formatDateOnly(c.dueDate);
    return {
      id: c.id,
      period: c.billingPeriod,
      type: c.type,
      concept: c.concept,
      amountCents: c.amountCents,
      adjustedCents,
      adjustments: c.adjustments,
      personId: c.personId,
      disciplineId: c.disciplineId,
      ...(lateFees.has(c.id) ? { lateFee: lateFees.get(c.id)! } : {}),
      paidCents,
      outstandingCents,
      dueDate,
      status:
        netCents > 0n
          ? chargeStatus(netCents, paidCents)
          : c.adjustments.some((a) => a.type === 'VOID') ? 'VOIDED' : 'WAIVED',
      overdue: outstandingCents > 0n && dueDate < today,
    };
  });

  const statementPayments: StatementPayment[] = payments.map((p) => ({
    id: p.id,
    amountCents: p.amountCents,
    appliedCents: sum(p.allocations.map((a) => a.amountCents)),
    method: p.method,
    paidAt: p.paidAt,
    externalReference: p.externalReference,
    reversal: p.reversal && { userId: (p.reversal as { userId?: string | null }).userId ?? null, reason: p.reversal.reason, createdAt: p.reversal.createdAt },
  }));

  const chargedCents = sum(statementCharges.map((c) => c.amountCents));
  const appliedCents = sum(statementCharges.map((c) => c.paidCents));
  const paidCents = sum(statementPayments.filter((p) => !p.reversal).map((p) => p.amountCents));
  const adjustedCents = sum(statementCharges.map((c) => c.adjustedCents));
  const debtCents = chargedCents - adjustedCents - appliedCents;
  const creditCents = paidCents - appliedCents;
  const overdueCents = sum(
    statementCharges.filter((c) => c.overdue).map((c) => c.outstandingCents),
  );

  return {
    accountId,
    currency: CURRENCY,
    status: overdueCents > 0n ? 'IN_ARREARS' : 'UP_TO_DATE',
    totals: {
      chargedCents,
      adjustedCents,
      paidCents,
      appliedCents,
      debtCents,
      creditCents,
      balanceCents: debtCents - creditCents,
      overdueCents,
      advanceCents: sum(advances.map((a) => a.heldCents)),
    },
    advances,
    charges: statementCharges,
    payments: statementPayments,
  };
}
