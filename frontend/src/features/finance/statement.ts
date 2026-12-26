export type Statement = {
  accountId: string;
  currency: 'ARS';
  status: 'UP_TO_DATE' | 'IN_ARREARS';
  totals: {
    chargedCents: number;
    paidCents: number;
    appliedCents: number;
    debtCents: number;
    creditCents: number;
    balanceCents: number;
    overdueCents: number;
  };
  charges: {
    id: string;
    concept: string;
    dueDate: string;
    amountCents: number;
    paidCents: number;
    outstandingCents: number;
    overdue: boolean;
  }[];
  payments: { id: string; paidAt: string; method: keyof typeof methods; amountCents: number; appliedCents: number }[];
};

export const methods = { CASH: 'Efectivo', TRANSFER: 'Transferencia', MERCADO_PAGO: 'Mercado Pago', OTHER: 'Otro' };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cents(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// balanceCents = deuda − saldo a favor: puede ser negativo.
function signedCents(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export function isStatement(value: unknown, accountId: string): value is Statement {
  if (!record(value) || value.accountId !== accountId || value.currency !== 'ARS' ||
    (value.status !== 'UP_TO_DATE' && value.status !== 'IN_ARREARS') || !record(value.totals)) return false;
  const totals = value.totals;
  return cents(totals.chargedCents) && cents(totals.paidCents) && cents(totals.appliedCents) &&
    cents(totals.debtCents) && cents(totals.creditCents) && signedCents(totals.balanceCents) &&
    cents(totals.overdueCents) &&
    Array.isArray(value.charges) && value.charges.every(c => record(c) && typeof c.id === 'string' &&
      typeof c.concept === 'string' && typeof c.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.dueDate) &&
      cents(c.amountCents) && cents(c.paidCents) && cents(c.outstandingCents) && typeof c.overdue === 'boolean') &&
    Array.isArray(value.payments) && value.payments.every(p => record(p) && typeof p.id === 'string' &&
      typeof p.method === 'string' && Object.hasOwn(methods, p.method) && typeof p.paidAt === 'string' &&
      Number.isFinite(Date.parse(p.paidAt)) && cents(p.amountCents) && cents(p.appliedCents));
}

// Sin decimales: los centavos se agregan a mano como texto, así no pasan por float.
const pesosFormat = new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const dueDateFormat = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires',
});

/**
 * Importe en centavos (entero) a pesos. Intl formatea la parte entera (BigInt, sin float)
 * y los dos dígitos de centavos se pegan como texto, así no hay pérdida de precisión
 * aunque el monto sea grande.
 */
export function pesos(amountCents: number): string {
  const cents = BigInt(amountCents);
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  const whole = pesosFormat.format(abs / 100n);
  const fraction = String(abs % 100n).padStart(2, '0');
  return `${sign}${whole},${fraction}`;
}

/** Vencimiento (YYYY-MM-DD, fecha de Argentina) a dd/mm/aaaa sin corrimiento de día. */
export function dueDate(value: string): string {
  // Mediodía en Argentina: ninguna zona horaria puede cambiarle el día.
  return dueDateFormat.format(new Date(`${value}T12:00:00-03:00`));
}
