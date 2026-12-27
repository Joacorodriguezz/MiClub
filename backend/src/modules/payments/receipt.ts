/**
 * Lo que muestra un comprobante, a partir de las aplicaciones de un pago. Lo usa toda vista de recibo: anular un
 * recargo ya pagado deja dos aplicaciones (la original y su contraasiento) que no tienen que verse como «1.000» y
 * «-1.000».
 */

export interface ReceiptAllocation {
  chargeId: string;
  amountCents: bigint;
  charge: { concept: string };
}

/** Una línea por cargo, en el orden en que se aplicó; sin las que dan cero. */
export function receiptLines(allocations: readonly ReceiptAllocation[]): { concept: string; amountCents: bigint }[] {
  const byCharge = new Map<string, { concept: string; amountCents: bigint }>();
  for (const a of allocations) {
    const line = byCharge.get(a.chargeId) ?? { concept: a.charge.concept, amountCents: 0n };
    line.amountCents += a.amountCents;
    byCharge.set(a.chargeId, line);
  }
  return [...byCharge.values()].filter((line) => line.amountCents !== 0n);
}

/** Lo que del pago no cancela ningún cargo: queda a favor. Cero en un pago revertido. */
export function receiptCredit(
  payment: { amountCents: bigint; reversal: unknown }, lines: readonly { amountCents: bigint }[],
): bigint {
  return payment.reversal ? 0n : lines.reduce((left, line) => left - line.amountCents, payment.amountCents);
}
