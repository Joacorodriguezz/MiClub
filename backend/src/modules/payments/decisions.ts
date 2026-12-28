import { type PaymentProvider } from '../../infrastructure/payments/provider';

// Decisiones puras de cobro: sin base, sin proveedor y sin reloj propio.

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cuánto después de cambiar de cuenta puede asentarse todavía un pago de la anterior. */
const CHANGE_MARGIN_MS = 5 * 60_000;

export type ApplyOutcome =
  | 'recorded' | 'reversed' | 'unchanged' | 'ignored'
  | 'unknown-reference' | 'wrong-currency' | 'partial-refund' | 'reversed-but-approved' | 'reference-taken';

export const providerReference = (provider: PaymentProvider, paymentId: string) =>
  `${provider.referencePrefix}:${paymentId}`;

export const discrepancyOf = (provider: PaymentProvider, outcome: ApplyOutcome): string | undefined => {
  const name = provider.displayName;
  return ({
    'unknown-reference': `${name} tiene un pago con una referencia que no existe en MiClub`,
    'wrong-currency': 'El pago está en otra moneda o tiene un monto inválido',
    'partial-refund': 'El pago tiene una devolución parcial: hay que ajustarla a mano',
    'reversed-but-approved': `El pago está revertido en MiClub y aprobado en ${name}`,
    'reference-taken': `Hay un pago cargado a mano con la referencia de este cobro de ${name}`,
  } as Partial<Record<ApplyOutcome, string>>)[outcome];
};

/** Lo que se cobra: lo pendiente, o la parte elegida. Null si no queda nada. */
export function selectCharges(
  charges: readonly { id: string; concept: string; outstandingCents: bigint }[], chosen: readonly string[] | undefined,
) {
  const open = charges.filter((c) => c.outstandingCents > 0n && (!chosen || chosen.includes(c.id)));
  if (open.length === 0) return null;
  return {
    chargeIds: open.map((c) => c.id),
    amountCents: open.reduce((acc, c) => acc + c.outstandingCents, 0n),
    title: open.length === 1 ? open[0]!.concept : `${open.length} cuotas del club`,
  };
}

/** Si conviene renovar el acceso antes de usarlo. */
export const needsRefresh = (expiresAt: Date, now: Date, beforeMs: number) => expiresAt.getTime() - now.getTime() < beforeMs;

/** Hasta cuándo lo asentado pudo ser de una cuenta que ya no se consulta. */
export const unlistedCutoff = (retiredAt: Date | null) => retiredAt && new Date(retiredAt.getTime() + CHANGE_MARGIN_MS);
