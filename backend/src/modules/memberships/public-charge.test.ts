import { describe, expect, it } from 'vitest';
import { publicCharge } from './member.routes';

const charge = (adjustments: { type: 'DISCOUNT' | 'VOID'; kind: 'SCHOLARSHIP' | 'SIBLING' | null; reason: string }[]) =>
  ({
    id: 'c1', concept: 'Fútbol 03/2026 (Ana)', dueDate: '2026-03-10', period: { year: 2026, month: 3 }, amountCents: 20_000n,
    adjustedCents: 10_000n, paidCents: 0n, outstandingCents: 10_000n, overdue: false, status: 'PENDING',
    adjustments: adjustments.map((a) => ({ ...a, amountCents: 10_000n, createdAt: new Date() })),
  }) as unknown as Parameters<typeof publicCharge>[0];

describe('lo que el socio ve de un cargo', () => {
  it('la nota interna de una beca no sale: queda "Beca total" o "Beca parcial (50 %)"', () => {
    const total = publicCharge(charge([{ type: 'DISCOUNT', kind: 'SCHOLARSHIP', reason: 'Beca total: situación económica de la familia' }]));
    expect(total.adjustments[0]!.reason).toBe('Beca total');
    const partial = publicCharge(charge([{ type: 'DISCOUNT', kind: 'SCHOLARSHIP', reason: 'Beca parcial (50 %): lo pidió la directora' }]));
    expect(partial.adjustments[0]!.reason).toBe('Beca parcial (50 %)');
  });

  it('los demás ajustes conservan su motivo', () => {
    const view = publicCharge(charge([
      { type: 'DISCOUNT', kind: 'SIBLING', reason: 'Precio hermano, familia (15 %)' },
      { type: 'VOID', kind: null, reason: 'Se cargó mal: duplicado' },
    ]));
    expect(view.adjustments.map((a) => a.reason)).toEqual(['Precio hermano, familia (15 %)', 'Se cargó mal: duplicado']);
  });
});
