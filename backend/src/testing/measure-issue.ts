import { randomUUID } from 'node:crypto';
import { createPrismaClient } from '../infrastructure/database/prismaClient';
import { createRuntimeClient } from '../infrastructure/database/runtimeClient';
import { type TenantTransaction, withTenant } from '../infrastructure/database/tenant';
import { createBillingPeriod, issueBillingPeriod } from '../modules/finance/billing-periods.service';
import { previewFees } from '../modules/finance/fees.service';
import { issueDisciplineFees } from '../modules/finance/discipline-billing.service';
import { createCategory } from '../modules/people/people.service';
import { seedLargeClub } from '../seed/large';
import { deleteOrganizations } from './helpers';

/**
 * Mide la EMISIÓN de cuotas por cantidad de cuentas: `npm run measure:issue -- 300 1500 5000`.
 * Dos caminos, los mismos de `POST /billing-periods/:id/issue`: por cuenta (club sin disciplinas) y por
 * disciplina. Emite varios meses seguidos y el último con 30 % de cuentas con saldo a favor (se aplica
 * dentro de la emisión). Club descartable por medición. Necesita DATABASE_URL y RUNTIME_DATABASE_URL.
 */
const MONTHS = 6;
const due = (month: number) => new Date(Date.UTC(2026, month - 1, 10));

async function main(): Promise<void> {
  const sizes = process.argv.slice(2).map(Number).filter((n) => n > 0);
  const admin = createPrismaClient(process.env.DATABASE_URL);
  const runtime = createRuntimeClient(process.env.RUNTIME_DATABASE_URL ?? '');
  const made: string[] = [];
  const userIds: string[] = [];

  const newClub = async (label: string) => {
    const org = await admin.organization.create({ data: { name: label, slug: `emision-${randomUUID().slice(0, 12)}` } });
    const user = await admin.user.create({ data: { authUserId: randomUUID(), email: `${randomUUID()}@medicion.test` } });
    await admin.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
    made.push(org.id);
    userIds.push(user.id);
    const run = <T>(fn: (tx: TenantTransaction) => Promise<T>) => withTenant(org.id, fn, runtime, { timeoutMs: 600_000 });
    return { orgId: org.id, userId: user.id, run };
  };
  /** Saldo a favor: un pago adelantado sin aplicar en el 30 % de las cuentas. */
  const credit = async (club: Awaited<ReturnType<typeof newClub>>) => {
    await club.run((tx) => tx.$executeRaw`
      INSERT INTO payments (organization_id, account_id, amount_cents, currency, method, paid_at, recorded_by_user_id)
      SELECT organization_id, id, 10000000, 'ARS', 'CASH', now(), ${club.userId}::uuid FROM accounts
      WHERE organization_id = ${club.orgId}::uuid AND abs(hashtext(id::text)) % 10 < 3`);
  };
  const timed = async (fn: () => Promise<number>) => {
    const started = performance.now();
    const created = await fn();
    return { ms: Math.round(performance.now() - started), created };
  };
  const report = (label: string, runs: { ms: number; created: number }[]) => {
    const previous = runs.slice(0, -1).map((r) => r.ms);
    const last = runs.at(-1)!;
    console.log(`${label}: primera ${runs[0]!.ms} ms, máx meses 1-${previous.length} ${Math.max(...previous)} ms, ` +
      `con saldo a favor ${last.ms} ms (${last.created} cargos)`);
  };

  try {
    for (const accounts of sizes.length ? sizes : [300, 1500, 5000]) {
      // Por cuenta: una persona con categoría por cuenta.
      const plain = await newClub(`Emisión ${accounts}`);
      await plain.run(async (tx) => {
        const category = await createCategory(tx, plain.orgId, { name: 'Activo', amountCents: 500_000n, validFrom: new Date(Date.UTC(2025, 0, 1)) }, plain.userId);
        const ids = Array.from({ length: accounts }, () => randomUUID());
        await tx.account.createMany({ data: ids.map((id, i) => ({ id, organizationId: plain.orgId, name: `Cuenta ${i}` })) });
        await tx.person.createMany({
          data: ids.map((accountId, i) => ({
            organizationId: plain.orgId, accountId, categoryId: category.id, firstName: 'Socio', lastName: `N${i}`, joinedOn: new Date(Date.UTC(2025, 0, 1)),
          })),
        });
      });
      const runs = [];
      for (let month = 1; month <= MONTHS; month += 1) {
        if (month === MONTHS) await credit(plain);
        const period = await plain.run((tx) => createBillingPeriod(tx, plain.orgId, { year: 2026, month, dueDate: due(month) }));
        runs.push(await timed(() => plain.run(async (tx) => {
          const preview = await previewFees(tx, plain.orgId, period.id);
          return (await issueBillingPeriod(tx, plain.orgId, period.id, preview.items, plain.userId)).createdCount;
        })));
      }
      report(`${accounts} cuentas, por cuenta`, runs);

      // Por disciplina: ~1,9 socios por cuenta, con inscripciones, becas y descuentos.
      const big = await newClub(`Emisión disciplinas ${accounts}`);
      const seeded = await seedLargeClub(runtime, big.orgId, big.userId, { members: Math.round(accounts * 1.875), today: '2026-09-15' });
      await credit(big);
      const next = await big.run((tx) => createBillingPeriod(tx, big.orgId, { year: 2026, month: 10, dueDate: due(10) }));
      const last = await timed(() => big.run(async (tx) => (await issueDisciplineFees(tx, big.orgId, next.id, null, big.userId)).createdCount));
      report(`${seeded.accounts} cuentas (${seeded.members} socios), por disciplina`,
        [...seeded.issueMs.map((ms) => ({ ms, created: 0 })), last]);
    }
  } finally {
    await deleteOrganizations(admin, made);
    await admin.user.deleteMany({ where: { id: { in: userIds } } });
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
