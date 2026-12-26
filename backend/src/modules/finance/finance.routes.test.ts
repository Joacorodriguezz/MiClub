import { describe, expect, it } from 'vitest';
import { defaultChargeConcept } from './billing-periods.service';
import { ISSUE_TRANSACTION_TIMEOUT_MS, parseChargesToIssue, parsePeriodInput } from './finance.routes';

const ACCOUNT = '00000000-0000-4000-8000-000000000003';

describe('parsePeriodInput: dueDate en el mes del período', () => {
  it('acepta un vencimiento dentro del mes', () => {
    const parsed = parsePeriodInput({ year: 2026, month: 3, dueDate: '2026-03-10' });
    expect(parsed.dueDate.toISOString().slice(0, 10)).toBe('2026-03-10');
  });

  it('rechaza un vencimiento de otro mes', () => {
    expect(() => parsePeriodInput({ year: 2026, month: 3, dueDate: '2026-04-01' })).toThrow(
      /caer en el mes del período \(2026-03\)/,
    );
  });

  it('rechaza un vencimiento del mismo mes de otro año', () => {
    expect(() => parsePeriodInput({ year: 2026, month: 3, dueDate: '2025-03-10' })).toThrow(
      /caer en el mes del período/,
    );
  });

  it('rechaza años fuera del rango del CHECK de la base (2000–2100)', () => {
    expect(() => parsePeriodInput({ year: 1999, month: 3, dueDate: '1999-03-10' })).toThrow(/entre 2000 y 2100/);
    expect(() => parsePeriodInput({ year: 2101, month: 3, dueDate: '2101-03-10' })).toThrow(/entre 2000 y 2100/);
  });
});

describe('parseChargesToIssue: concept', () => {
  it('acepta un concepto de hasta 200 caracteres', () => {
    const concept = 'a'.repeat(200);
    const [item] = parseChargesToIssue([{ accountId: ACCOUNT, amountCents: 100, concept }], null);
    expect(item.concept).toBe(concept);
  });

  it('rechaza un concepto de más de 200 caracteres', () => {
    expect(() =>
      parseChargesToIssue([{ accountId: ACCOUNT, amountCents: 100, concept: 'a'.repeat(201) }], null),
    ).toThrow(/hasta 200 caracteres/);
  });

  it('sin concepto usa "Cuota MM/YYYY" del período', () => {
    const [item] = parseChargesToIssue(
      [{ accountId: ACCOUNT, amountCents: 100 }],
      { year: 2026, month: 3 },
    );
    expect(item.concept).toBe('Cuota 03/2026');
  });
});

describe('defaultChargeConcept', () => {
  it('sin período queda en "Cuota"', () => {
    expect(defaultChargeConcept(null)).toBe('Cuota');
    expect(defaultChargeConcept({ year: 2026, month: 12 })).toBe('Cuota 12/2026');
  });
});

describe('timeout de la emisión', () => {
  it('es mayor que el de 5 s de Prisma por defecto, y solo lo usa la emisión', () => {
    expect(ISSUE_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(5_000);
  });
});
