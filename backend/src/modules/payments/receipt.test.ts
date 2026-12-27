import { describe, expect, it } from 'vitest';
import { receiptCredit, receiptLines } from './receipt';

const of = (chargeId: string, amountCents: bigint) => ({ chargeId, amountCents, charge: { concept: chargeId } });

describe('comprobante', () => {
  it('suma por cargo, omite lo que da cero y muestra lo que queda a favor', () => {
    const lines = receiptLines([of('cuota', 900n), of('recargo', 100n), of('recargo', -100n), of('cuota', 50n)]);
    expect(lines).toEqual([{ concept: 'cuota', amountCents: 950n }]);
    expect(receiptCredit({ amountCents: 1_050n, reversal: null }, lines)).toBe(100n);
    expect(receiptCredit({ amountCents: 1_050n, reversal: {} }, lines)).toBe(0n);
  });
});
