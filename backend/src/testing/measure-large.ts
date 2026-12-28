import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '../infrastructure/database/prismaClient';
import { withTenant } from '../infrastructure/database/tenant';
import { createRuntimeClient } from '../infrastructure/database/runtimeClient';
import { disciplineSummary, listDebtors } from '../modules/finance/debtors.service';
import { planDisciplineFees } from '../modules/finance/discipline-billing.service';
import { listDebtorFamilies } from '../modules/finance/families.service';
import { getClubHome } from '../modules/finance/home.service';
import { listIncompletePeriods } from '../modules/finance/incomplete-periods';
import { getAccountLibreta, getPersonLibreta } from '../modules/finance/libreta.service';
import { seedLargeClub } from '../seed/large';
import { deleteOrganizations } from './helpers';

/**
 * Mide la emisión y la consulta de deudores con volumen: `npm run measure:large -- 1800 5000`.
 * Crea un club descartable por cada tamaño, lo carga con el seed grande y lo borra al final.
 * MEASURE_MONTHS cambia cuántos meses se emiten (4 si no se dice).
 * Necesita DATABASE_URL (dueño de las tablas, para crear y borrar) y RUNTIME_DATABASE_URL.
 */
async function main(): Promise<void> {
  const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
  const admin = createPrismaClient(process.env.DATABASE_URL);
  const runtime = createRuntimeClient(process.env.RUNTIME_DATABASE_URL ?? '');
  const today = process.env.MEASURE_TODAY ?? '2026-12-26';
  try {
    for (const members of sizes.length ? sizes : [1800]) {
      const org = await admin.organization.create({ data: { name: `Medición ${members}`, slug: `medicion-${members}-${randomUUID().slice(0, 8)}` } });
      const user = await admin.user.create({ data: { authUserId: randomUUID(), email: `${randomUUID()}@medicion.test` } });
      await admin.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
      try {
        const started = Date.now();
        const seeded = await seedLargeClub(runtime, org.id, user.id, { members, today, months: Number(process.env.MEASURE_MONTHS ?? 4), analyze: process.env.NO_ANALYZE !== '1' });
        console.log(`\n== ${members} socios (${seeded.accounts} cuentas, ${seeded.enrollments} inscripciones, ${seeded.charges} cargos) — seed ${Date.now() - started} ms`);
        console.log(`emisión por período (ms): ${seeded.issueMs.join(', ')}`);
        // Después de una carga masiva el planificador no tiene estadísticas hasta que corre el autovacuum
        // (~1 min). Con NO_ANALYZE=1 el seed no corre ANALYZE y se mide ese caso, sin esperar.
        const time = async <T>(label: string, fn: () => Promise<T>) => {
          const runs: number[] = [];
          let last!: T;
          for (let i = 0; i < 5; i += 1) {
            const t = performance.now();
            last = await fn();
            runs.push(performance.now() - t);
          }
          runs.sort((a, b) => a - b);
          console.log(`${label}: mediana ${runs[2]!.toFixed(0)} ms, máx ${runs[4]!.toFixed(0)} ms`);
          return last;
        };
        const run = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
        const all = await time('deudores (página de 50, orden por deuda)', () => run((tx) => listDebtors(tx, org.id, { limit: 50 }, today)));
        console.log(`  deudores totales: ${all.total}`);
        const sample = await run((tx) => tx.discipline.findFirstOrThrow({ where: { organizationId: org.id, name: 'Fútbol' } }));
        await time('deudores filtrados por disciplina', () => run((tx) => listDebtors(tx, org.id, { disciplineId: sample.id, limit: 50 }, today)));
        await time('deudores con 2+ meses, por nombre', () => run((tx) => listDebtors(tx, org.id, { minMonthsOwed: 2, sort: 'name', limit: 50 }, today)));
        await time('deudores con búsqueda por nombre', () => run((tx) => listDebtors(tx, org.id, { search: 'gom', limit: 50 }, today)));
        const firstPage = await run((tx) => listDebtors(tx, org.id, { limit: 50 }, today));
        await time('deudores 2ª página (cursor)', () => run((tx) => listDebtors(tx, org.id, { limit: 50, cursor: firstPage.nextCursor ?? undefined }, today)));
        await time('resumen por disciplina y categoría', () => run((tx) => disciplineSummary(tx, org.id, { today })));
        // Libreta anual, deudores por familia e inicio del club.
        const fam = await time('familias deudoras (página de 50, por deuda)', () => run((tx) => listDebtorFamilies(tx, org.id, { limit: 50 }, { today })));
        console.log(`  familias deudoras: ${fam.total}`);
        await time('familias deudoras con 2+ meses, por nombre', () => run((tx) => listDebtorFamilies(tx, org.id, { minMonthsOwed: 2, sort: 'name', limit: 50 }, { today })));
        await time('familias deudoras sin avisar', () => run((tx) => listDebtorFamilies(tx, org.id, { notice: 'unnoticed', limit: 50 }, { today })));
        await time('familias deudoras sin categoría', () => run((tx) => listDebtorFamilies(tx, org.id, { uncategorized: true, limit: 50 }, { today })));
        await time('familias deudoras con búsqueda', () => run((tx) => listDebtorFamilies(tx, org.id, { search: 'gom', limit: 50 }, { today })));
        await time('familias deudoras 2ª página (cursor)', () => run((tx) => listDebtorFamilies(tx, org.id, { limit: 50, cursor: fam.nextCursor ?? undefined }, { today })));
        const first = fam.families[0]!;
        await time('libreta de una familia', () => run((tx) => getAccountLibreta(tx, org.id, first.accountId, { year: 2026, today })));
        await time('libreta de un socio', () => run((tx) => getPersonLibreta(tx, org.id, first.members[0]!.personId, { year: 2026, today })));
        // Referencia: el resumen de emisión de cada mes, uno por uno (así se calculaba antes de juntar las lecturas).
        const issued = await run((tx) => tx.billingPeriod.findMany({ where: { organizationId: org.id, status: 'ISSUED' }, orderBy: [{ year: 'desc' }, { month: 'desc' }], take: 12 }));
        const oneByOne = await time('meses incompletos, mes por mes (referencia)', () => run(async (tx) => {
          const list: { id: string; missingCount: number }[] = [];
          for (const { id } of issued) {
            const plan = await planDisciplineFees(tx, org.id, id);
            if (plan.items.length > 0 || plan.categoriesWithoutPrice.length > 0) list.push({ id, missingCount: plan.items.length });
          }
          return list;
        }));
        const incomplete = await time(`meses incompletos (${issued.length} meses emitidos)`, () => run((tx) => listIncompletePeriods(tx, org.id)));
        if (JSON.stringify(incomplete) !== JSON.stringify(oneByOne)) throw new Error('Los meses incompletos no coinciden con el resumen de cada mes');
        console.log(`  meses con cuotas por emitir: ${incomplete.length}`);
        await time('inicio del club', () => run((tx) => getClubHome(tx, org.id, { today })));
      } finally {
        await deleteOrganizations(admin, [org.id]);
        await admin.user.deleteMany({ where: { id: user.id } });
      }
    }
  } finally {
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
