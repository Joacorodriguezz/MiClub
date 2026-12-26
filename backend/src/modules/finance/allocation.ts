/**
 * Reparto de pagos sobre cargos, sin acceso a la base (testeable en aislamiento).
 *
 * Regla: FIFO. Los pagos más viejos cancelan primero los cargos más viejos.
 * Las dos listas llegan ya ordenadas por antigüedad.
 */
export interface AvailablePayment {
  id: string;
  availableCents: bigint;
}

export interface OpenCharge {
  id: string;
  outstandingCents: bigint;
}

export interface Allocation {
  paymentId: string;
  chargeId: string;
  amountCents: bigint;
}

export function allocateFifo(payments: AvailablePayment[], charges: OpenCharge[]): Allocation[] {
  const available = payments.map((p) => p.availableCents);
  const outstanding = charges.map((c) => c.outstandingCents);
  const allocations: Allocation[] = [];

  let p = 0;
  let c = 0;
  while (p < payments.length && c < charges.length) {
    if (available[p] <= 0n) {
      p += 1;
      continue;
    }
    if (outstanding[c] <= 0n) {
      c += 1;
      continue;
    }

    const amountCents = available[p] < outstanding[c] ? available[p] : outstanding[c];
    allocations.push({ paymentId: payments[p].id, chargeId: charges[c].id, amountCents });
    available[p] -= amountCents;
    outstanding[c] -= amountCents;
  }

  return allocations;
}

/**
 * FIFO para varias cuentas a la vez. Agrupa por `accountId` manteniendo el orden
 * de llegada (ya viene ordenado por antigüedad), y reparte dentro de cada cuenta.
 * Cuentas sin pagos o sin deuda no generan aplicaciones.
 */
export function allocateFifoByAccount(
  payments: (AvailablePayment & { accountId: string })[],
  charges: (OpenCharge & { accountId: string })[],
): Allocation[] {
  const paymentsByAccount = new Map<string, AvailablePayment[]>();
  for (const { accountId, ...payment } of payments) {
    const list = paymentsByAccount.get(accountId) ?? [];
    list.push(payment);
    paymentsByAccount.set(accountId, list);
  }
  const chargesByAccount = new Map<string, OpenCharge[]>();
  for (const { accountId, ...charge } of charges) {
    const list = chargesByAccount.get(accountId) ?? [];
    list.push(charge);
    chargesByAccount.set(accountId, list);
  }

  const allocations: Allocation[] = [];
  for (const [accountId, accountPayments] of paymentsByAccount) {
    allocations.push(
      ...allocateFifo(accountPayments, chargesByAccount.get(accountId) ?? []),
    );
  }
  return allocations;
}

/** Estado de un cargo derivado de lo aplicado. Nunca se guarda. */
export type ChargeStatus = 'PENDING' | 'PARTIAL' | 'PAID';

export function chargeStatus(amountCents: bigint, paidCents: bigint): ChargeStatus {
  if (paidCents <= 0n) return 'PENDING';
  if (paidCents < amountCents) return 'PARTIAL';
  return 'PAID';
}
