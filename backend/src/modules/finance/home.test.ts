import { describe, expect, it } from 'vitest';
import { OUTLIER_MAX, percentOf, ratioBp, type RollupInput, rollup, sameHeightLastMonth } from './home.service';

describe('porcentajes del inicio', () => {
  it('porcentaje entero con mitades hacia arriba, y nada si no hay qué cobrar', () => {
    expect(percentOf(1n, 3n)).toBe(33);
    expect(percentOf(1n, 8n)).toBe(13);
    expect(percentOf(5n, 5n)).toBe(100);
    expect(percentOf(0n, 0n)).toBeNull();
  });
  it('atraso en puntos básicos', () => {
    expect(ratioBp(1n, 4n)).toBe(2500);
    expect(ratioBp(0n, 0n)).toBe(0);
  });
});

describe('el mes anterior a la misma altura', () => {
  it('mismo día del mes anterior; si no existe, el último', () => {
    expect(sameHeightLastMonth('2026-12-18')).toEqual({ first: '2026-11-01', last: '2026-11-30', cutoff: '2026-11-18' });
    expect(sameHeightLastMonth('2026-03-31')).toEqual({ first: '2026-02-01', last: '2026-02-28', cutoff: '2026-02-28' });
    expect(sameHeightLastMonth('2027-01-05')).toEqual({ first: '2026-12-01', last: '2026-12-31', cutoff: '2026-12-05' });
  });
});

const row = (n: number, over: Partial<RollupInput>): RollupInput => ({
  enrollmentId: `e${n}`, personId: `p${n}`, disciplineId: 'd1', disciplineName: 'Fútbol', leagueId: 'l1', category: 'Novena',
  active: true, billed: 1_000n, overdue: 0n, monthNet: 1_000n, monthPaid: 1_000n, ...over,
});

describe('resumen por disciplina y categorías fuera de lo normal', () => {
  it('ordena las disciplinas de la de más atraso a la de menos', () => {
    const { disciplines } = rollup([
      row(1, { disciplineId: 'a', disciplineName: 'Vóley', overdue: 100n }),
      row(2, { disciplineId: 'b', disciplineName: 'Hockey', overdue: 500n }),
      row(3, { disciplineId: 'c', disciplineName: 'Natación', overdue: 0n }),
    ]);
    expect(disciplines.map((d) => d.name)).toEqual(['Hockey', 'Vóley', 'Natación']);
    expect(disciplines[0]).toMatchObject({ overdueRatioBp: 5000, debtorPeople: 1, monthPercent: 100 });
  });

  it('una categoría es atípica con inscriptos suficientes, 150 % del atraso del club y 10 puntos de diferencia', () => {
    const rows: RollupInput[] = [];
    // Novena: 6 inscriptos, 4 con atraso total. Resto del club: 30 inscriptos con poco atraso.
    for (let i = 0; i < 6; i += 1) rows.push(row(i, { category: 'Novena', overdue: i < 4 ? 1_000n : 0n }));
    for (let i = 10; i < 40; i += 1) rows.push(row(i, { category: 'Octava', disciplineId: 'd2', disciplineName: 'Hockey', overdue: i < 12 ? 1_000n : 0n }));
    // Séptima: atraso alto pero solo 3 inscriptos → no cuenta.
    for (let i = 50; i < 53; i += 1) rows.push(row(i, { category: 'Séptima', disciplineId: 'd3', disciplineName: 'Vóley', overdue: 1_000n }));
    const { outliers } = rollup(rows);
    expect(outliers.map((o) => o.category)).toEqual(['Novena']);
    expect(outliers[0]!.overdueRatioBp).toBeGreaterThan(outliers[0]!.clubRatioBp);
  });

  it('informa a lo sumo tres y sin categoría nunca cuenta', () => {
    const rows: RollupInput[] = [];
    for (let c = 0; c < 5; c += 1) {
      for (let i = 0; i < 6; i += 1) rows.push(row(c * 10 + i, { category: `Cat${c}`, overdue: 1_000n - BigInt(c) * 10n }));
    }
    for (let i = 100; i < 300; i += 1) rows.push(row(i, { category: null, overdue: 0n }));
    expect(rollup(rows).outliers.length).toBeLessThanOrEqual(OUTLIER_MAX);
    expect(rollup(rows).outliers.every((o) => o.category.startsWith('Cat'))).toBe(true);
  });
});
