import { describe, expect, it } from 'vitest';
import type { NewManualPayment } from './payments.service';
import { normalizeRequest, sameRequest } from './request';

const input = (over: Partial<NewManualPayment> = {}): NewManualPayment => ({
  accountId: 'a1', amountCents: 10_000n, method: 'CASH', paidAt: null, externalReference: null, notes: null, ...over,
});
const same = (a: Partial<NewManualPayment>, b: Partial<NewManualPayment>) =>
  sameRequest(normalizeRequest(input(a)), normalizeRequest(input(b)));
const slot = (month: number) => ({ year: 2099, month, personId: null, disciplineId: null });

describe('pedido de pago repetido con la misma clave', () => {
  it('el idéntico es el mismo, sin importar el orden de los adelantos', () => {
    expect(same({}, {})).toBe(true);
    expect(same({ chargeId: 'c1', advance: [slot(1), slot(2)] }, { chargeId: 'c1', advance: [slot(2), slot(1)] })).toBe(true);
  });

  it.each<[string, Partial<NewManualPayment>]>([
    ['otra cuenta', { accountId: 'a2' }],
    ['otro importe', { amountCents: 1n }],
    ['otro medio', { method: 'TRANSFER' }],
    ['otra fecha', { paidAt: new Date('2099-01-01T12:00:00Z') }],
    ['otra referencia', { externalReference: 'x' }],
    ['otras notas', { notes: 'x' }],
    ['otro cargo prioritario', { chargeId: 'c2' }],
    ['otros adelantos', { advance: [slot(3)] }],
  ])('%s es otro pedido', (_, change) => {
    expect(same({ chargeId: 'c1' }, { chargeId: 'c1', ...change })).toBe(false);
  });

  it('sacar el cargo prioritario también es otro pedido', () => {
    expect(same({ chargeId: 'c1' }, {})).toBe(false);
  });
});
