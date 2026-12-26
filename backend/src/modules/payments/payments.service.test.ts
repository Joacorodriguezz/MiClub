import { describe, expect, it } from 'vitest';
import { HttpError } from '../../shared/errors/http-error';
import { type NewManualPayment, recordManualPayment, samePayment } from './payments.service';

const ORG = '00000000-0000-4000-8000-000000000001';
const ACCOUNT = '00000000-0000-4000-8000-000000000002';
const PAID_AT = new Date('2026-11-03T18:00:00.000Z');

function input(overrides: Partial<NewManualPayment> = {}): NewManualPayment {
  return {
    requestId: '00000000-0000-4000-8000-0000000000aa',
    accountId: ACCOUNT,
    amountCents: 150000n,
    method: 'TRANSFER',
    paidAt: PAID_AT,
    externalReference: null,
    notes: 'Transferencia de octubre',
    ...overrides,
  };
}

/** Pago ya registrado, con la forma que devuelve Prisma. */
function stored(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    accountId: ACCOUNT,
    amountCents: 150000n,
    method: 'TRANSFER' as const,
    externalReference: null,
    paidAt: PAID_AT,
    notes: 'Transferencia de octubre',
    ...overrides,
  };
}

describe('samePayment (reintento con la misma Idempotency-Key)', () => {
  it('un reintento con los mismos datos es el mismo pago', () => {
    expect(samePayment(stored(), input())).toBe(true);
  });

  it('una fecha distinta no es el mismo pago', () => {
    const otherDay = new Date('2026-11-04T18:00:00.000Z');
    expect(samePayment(stored(), input({ paidAt: otherDay }))).toBe(false);
  });

  it('notas distintas no son el mismo pago', () => {
    expect(samePayment(stored(), input({ notes: 'otra cosa' }))).toBe(false);
    expect(samePayment(stored(), input({ notes: null }))).toBe(false);
  });

  it('monto, método, cuenta o referencia distintos no son el mismo pago', () => {
    expect(samePayment(stored(), input({ amountCents: 1n }))).toBe(false);
    expect(samePayment(stored(), input({ method: 'CASH' }))).toBe(false);
    expect(samePayment(stored(), input({ accountId: 'otra' }))).toBe(false);
    expect(samePayment(stored(), input({ externalReference: 'REF-1' }))).toBe(false);
  });

  it('sin paidAt en el reintento no se compara la fecha (el servidor puso la hora del primer intento)', () => {
    expect(samePayment(stored(), input({ paidAt: null }))).toBe(true);
  });
});

describe('recordManualPayment con Idempotency-Key reutilizada', () => {
  /**
   * tx mínimo: `account.findFirst` es la verificación de la cuenta, el lock es una
   * query más, y `payment.findFirst` devuelve el pago guardado.
   */
  function txWithExisting(existing: ReturnType<typeof stored>) {
    return {
      $queryRaw: async () => [],
      account: { findFirst: async () => ({ id: ACCOUNT, organizationId: ORG }) },
      payment: {
        findFirst: async () => ({ ...existing, id: 'pago-1', organizationId: ORG, allocations: [] }),
      },
    } as never;
  }

  it('devuelve 409 si la misma clave llega con otra fecha', async () => {
    const tx = txWithExisting(stored());
    const attempt = recordManualPayment(
      tx,
      ORG,
      input({ paidAt: new Date('2026-12-01T00:00:00.000Z') }),
      null,
    );
    await expect(attempt).rejects.toBeInstanceOf(HttpError);
    await expect(attempt).rejects.toMatchObject({ status: 409 });
  });

  it('devuelve el pago original (replayed) si el cuerpo coincide', async () => {
    const tx = txWithExisting(stored());
    const result = await recordManualPayment(tx, ORG, input(), null);
    expect(result.replayed).toBe(true);
    expect(result.payment.id).toBe('pago-1');
  });
});
