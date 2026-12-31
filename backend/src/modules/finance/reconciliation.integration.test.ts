import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../infrastructure/database/tenant';
import { parseDateOnly } from '../../shared/utils/dates';
import { seedLargeClub } from '../../seed/large';
import { adminClient, deleteOrganizations, runtimeClient } from '../../testing/helpers';
import { recordManualPayment, reverseManualPayment } from '../payments/payments.service';
import { disciplineSummary } from './debtors.service';
import { listDebtorFamilies } from './families.service';
import { adjustCharge, createCharge } from './fees.service';
import { periodTotals } from './billing-periods.service';
import { getClubHome } from './home.service';
import { getAccountStatement } from './ledger.service';
import { getAccountLibreta } from './libreta.service';

/**
 * Los números cierran: con el seed grande (1.800 socios) más los casos incómodos del ledger (cuotas viejas por
 * cuenta sin socio, cargos sueltos, pagos revertidos, anulaciones y saldo a favor), la cuenta corriente, la libreta,
 * los deudores por familia, el resumen por disciplina y el inicio del club dan lo mismo para la misma fecha.
 * La "verdad" se calcula aparte, con SQL directo sobre las tablas del ledger (importe − ajustes − aplicaciones
 * no revertidas), sin pasar por ninguno de los servicios que se comparan.
 */
const db = adminClient();
const runtime = runtimeClient();
const TODAY = '2026-12-05'; // diciembre ya se emitió y vence el 10: hay deuda vencida y deuda que todavía no venció
const orgs: string[] = [];
const authUsers: string[] = [];

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

interface Truth { account_id: string; debt: bigint; overdue: bigint; fee_person_debt: bigint; person_debt: bigint; person_overdue: bigint }

describe('los números cierran sobre todo el seed', () => {
  it('cuenta corriente, libreta, familias, resumen por disciplina e inicio dan lo mismo', { timeout: 900_000 }, async () => {
    const org = await db.organization.create({ data: { name: 'Cierre', slug: `cierre-${randomUUID().slice(0, 8)}` } });
    orgs.push(org.id);
    const authUserId = randomUUID();
    authUsers.push(authUserId);
    const user = await db.user.create({ data: { authUserId, email: `${authUserId}@test.local` } });
    await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
    const as = <R>(fn: Parameters<typeof withTenant<R>>[1]) => withTenant(org.id, fn, runtime, { timeoutMs: 300_000 });

    await seedLargeClub(runtime, org.id, user.id, { members: 1800, today: TODAY });

    // Casos incómodos sobre cuentas reales del seed.
    const accounts = await db.account.findMany({ where: { organizationId: org.id }, orderBy: { id: 'asc' }, select: { id: true } });
    const sep = await db.billingPeriod.findFirstOrThrow({ where: { organizationId: org.id, year: 2026, month: 9 } });
    const withPayment = await db.payment.findMany({ where: { organizationId: org.id }, orderBy: { id: 'asc' }, take: 60, select: { id: true, accountId: true } });
    const pick = (from: number, count: number) => accounts.slice(from, from + count).map((a) => a.id);

    // 1. Cuotas viejas por cuenta: sin socio ni disciplina (emisión anterior a las disciplinas).
    for (const accountId of pick(0, 6)) {
      await db.charge.create({ data: {
        organizationId: org.id, accountId, billingPeriodId: sep.id, type: 'FEE', concept: 'Cuota septiembre (por cuenta)',
        amountCents: 700_000n, dueDate: parseDateOnly('2026-09-10', 'f'), createdByUserId: user.id,
      } });
    }
    // 2. Cargos sueltos (matrícula y extraordinario), uno vencido y uno por vencer.
    for (const [i, accountId] of pick(10, 8).entries()) {
      await as((tx) => createCharge(tx, org.id, {
        accountId, type: i % 2 === 0 ? 'REGISTRATION' : 'EXTRAORDINARY', concept: 'Cargo suelto', amountCents: 300_000n,
        dueDate: parseDateOnly(i < 4 ? '2026-11-20' : '2026-12-20', 'f'),
      }, user.id));
    }
    // 3. Pagos revertidos: las cuotas que cubrían vuelven a deberse.
    for (const p of withPayment.slice(0, 15)) {
      await as((tx) => reverseManualPayment(tx, org.id, p.accountId, p.id, user.id, 'Cargado dos veces'));
    }
    // 4. Anulaciones y bonificaciones de lo que falta pagar.
    const open = await db.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM charges c WHERE c.organization_id = ${org.id}::uuid AND c.person_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.charge_id = c.id)
        -- Con saldo suficiente para bonificar: una beca total deja el cargo en cero y ya no admite ajustes.
        AND c.amount_cents - COALESCE((SELECT sum(j.amount_cents) FROM charge_adjustments j WHERE j.charge_id = c.id), 0) > 100000
      ORDER BY c.id LIMIT 24`;
    for (const [i, c] of open.entries()) {
      await as((tx) => adjustCharge(tx, org.id, c.id, i % 3 === 0 ? { type: 'VOID', reason: 'Baja' } : { type: 'DISCOUNT', amountCents: 100_000n, reason: 'Bonificación' }, user.id));
    }
    // 5. Saldo a favor: pagos mayores a lo que se debe.
    for (const accountId of pick(100, 10)) {
      await as((tx) => recordManualPayment(tx, org.id, { accountId, amountCents: 50_000_000n, method: 'CASH', paidAt: new Date('2026-12-04T15:00:00.000Z'), externalReference: null, notes: null }, user.id, { acceptExcess: true }));
    }
    // 6. Inscripciones cerradas antes de hoy: su deuda sigue contando.
    await db.$executeRaw`UPDATE enrollments SET ended_on = '2026-10-31' WHERE id IN (
      SELECT id FROM enrollments WHERE organization_id = ${org.id}::uuid ORDER BY id LIMIT 40)`;

    // La verdad, directo del ledger.
    const truth = await db.$queryRaw<Truth[]>`
      WITH l AS (
        SELECT c.account_id, c.person_id, c.type, c.billing_period_id, c.due_date,
               c.amount_cents - COALESCE((SELECT sum(a.amount_cents) FROM charge_adjustments a WHERE a.charge_id = c.id), 0)
                 - COALESCE((SELECT sum(pa.amount_cents) FROM payment_allocations pa
                             WHERE pa.charge_id = c.id AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)), 0) AS out,
               (SELECT bp.year FROM billing_periods bp WHERE bp.id = c.billing_period_id) AS year
        FROM charges c WHERE c.organization_id = ${org.id}::uuid)
      SELECT account_id,
             COALESCE(sum(out), 0)::bigint AS debt,
             COALESCE(sum(out) FILTER (WHERE due_date < ${TODAY}::date), 0)::bigint AS overdue,
             COALESCE(sum(out) FILTER (WHERE type = 'FEE' AND person_id IS NOT NULL AND year = 2026), 0)::bigint AS fee_person_debt,
             COALESCE(sum(out) FILTER (WHERE person_id IS NOT NULL), 0)::bigint AS person_debt,
             COALESCE(sum(out) FILTER (WHERE person_id IS NOT NULL AND due_date < ${TODAY}::date), 0)::bigint AS person_overdue
      FROM l GROUP BY account_id`;
    const total = (pick: (t: Truth) => bigint) => truth.reduce((acc, t) => acc + pick(t), 0n);
    const truthOf = new Map(truth.map((t) => [t.account_id, t]));
    expect(total((t) => t.debt)).toBeGreaterThan(0n);

    // Cuenta corriente y libreta, cuenta por cuenta.
    const mismatches: string[] = [];
    let statementDebt = 0n;
    let libretaDebt = 0n;
    const overdueAccounts = new Set<string>();
    for (const { id: accountId } of accounts) {
      const t = truthOf.get(accountId);
      const [statement, libreta] = await as(async (tx) => [
        await getAccountStatement(tx, org.id, accountId, TODAY),
        await getAccountLibreta(tx, org.id, accountId, { year: 2026, today: TODAY }),
      ] as const);
      statementDebt += statement.totals.debtCents;
      const lDebt = libreta.people.reduce((acc, p) => acc + p.lines.reduce((a, l) => a + l.totals.debtCents, 0n), 0n);
      libretaDebt += lDebt;
      if (statement.totals.overdueCents > 0n) overdueAccounts.add(accountId);
      if (statement.totals.debtCents !== (t?.debt ?? 0n)) mismatches.push(`cuenta corriente ${accountId}: ${statement.totals.debtCents} ≠ ${t?.debt ?? 0n}`);
      if (statement.totals.overdueCents !== (t?.overdue ?? 0n)) mismatches.push(`vencido ${accountId}: ${statement.totals.overdueCents} ≠ ${t?.overdue ?? 0n}`);
      if (lDebt !== (t?.fee_person_debt ?? 0n)) mismatches.push(`libreta ${accountId}: ${lDebt} ≠ cuotas con socio ${t?.fee_person_debt ?? 0n}`);
      // Todo lo que la libreta no muestra (cuotas viejas sin socio, cargos sueltos) tiene que figurar aparte, no perderse.
      const hidden = statement.totals.debtCents - lDebt;
      const expectedHidden = (t?.debt ?? 0n) - (t?.fee_person_debt ?? 0n);
      if (hidden !== expectedHidden) mismatches.push(`fuera de la libreta ${accountId}: ${hidden} ≠ ${expectedHidden}`);
      // Con «De la cuenta» y otros años, el total de la libreta es la cuenta corriente.
      if (libreta.totals.debtCents !== statement.totals.debtCents) mismatches.push(`total libreta ${accountId}: ${libreta.totals.debtCents} ≠ ${statement.totals.debtCents}`);
      if (libreta.totals.overdueCents !== statement.totals.overdueCents) mismatches.push(`total vencido libreta ${accountId}: ${libreta.totals.overdueCents} ≠ ${statement.totals.overdueCents}`);
    }
    expect(mismatches.slice(0, 20)).toEqual([]);
    expect(statementDebt).toBe(total((t) => t.debt));
    expect(libretaDebt).toBe(total((t) => t.fee_person_debt));

    // Deudores por familia: una fila por cuenta con deuda vencida, con el total de la familia entera.
    const families: Awaited<ReturnType<typeof listDebtorFamilies>>['families'] = [];
    let cursor: string | undefined;
    do {
      const page = await as((tx) => listDebtorFamilies(tx, org.id, { limit: 200, cursor }, { today: TODAY }));
      families.push(...page.families);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(families.map((f) => f.accountId))).toEqual(overdueAccounts);
    for (const f of families) {
      const t = truthOf.get(f.accountId)!;
      expect([f.accountId, f.debtCents, f.overdueCents]).toEqual([f.accountId, t.debt, t.overdue]);
    }
    expect(families.reduce((acc, f) => acc + f.overdueCents, 0n)).toBe(total((t) => t.overdue));
    // Los integrantes suman lo de la familia, salvo lo que no es de ningún socio (cuotas viejas y cargos sueltos).
    for (const f of families) {
      const t = truthOf.get(f.accountId)!;
      expect(f.members.reduce((acc, m) => acc + m.debtCents, 0n)).toBe(t.person_debt);
    }

    // Resumen por disciplina: todo lo que tiene socio.
    const summary = await as((tx) => disciplineSummary(tx, org.id, { today: TODAY }));
    const byDiscipline = summary.disciplines.reduce((acc, d) => acc + d.debtCents, 0n);
    expect(byDiscipline + summary.socialFee.debtCents).toBe(total((t) => t.person_debt));
    expect(summary.disciplines.reduce((acc, d) => acc + d.overdueCents, 0n) + summary.socialFee.overdueCents).toBe(total((t) => t.person_overdue));

    // Inicio del club: lo que falta de este mes y de los anteriores es toda la deuda (nada vence después de diciembre).
    const home = await as((tx) => getClubHome(tx, org.id, { today: TODAY }));
    expect(home.collection.missingThisMonthCents + home.collection.otherMissingThisMonthCents + home.collection.missingPreviousMonthsCents).toBe(total((t) => t.debt));
    expect(home.collection.missingPreviousMonthsCents).toBe(total((t) => t.overdue) - (await overdueDecember(org.id)));
    const december = await db.billingPeriod.findFirstOrThrow({ where: { organizationId: org.id, year: 2026, month: 12 } });
    const shown = (await as((tx) => periodTotals(tx, org.id))).get(december.id)!;
    expect([home.collection.collectedCents, home.collection.missingThisMonthCents]).toEqual([shown.collectedCents, shown.outstandingCents]);
    expect(home.tasks.debtorFamilies).toBe(families.length);
    expect(home.disciplines.reduce((acc, d) => acc + d.overdueCents, 0n) + home.socialFee.overdueCents).toBe(total((t) => t.person_overdue));
  });
});

/** Lo vencido (antes de hoy) que es de diciembre. Con hoy = 5/12 no hay: diciembre vence el 10 (salvo cargos sueltos del 20). */
async function overdueDecember(organizationId: string): Promise<bigint> {
  const [row] = await db.$queryRaw<{ total: bigint }[]>`
    SELECT COALESCE(sum(c.amount_cents - COALESCE((SELECT sum(a.amount_cents) FROM charge_adjustments a WHERE a.charge_id = c.id), 0)
             - COALESCE((SELECT sum(pa.amount_cents) FROM payment_allocations pa WHERE pa.charge_id = c.id
                         AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = pa.payment_id)), 0)), 0)::bigint AS total
    FROM charges c WHERE c.organization_id = ${organizationId}::uuid AND c.due_date >= '2026-12-01' AND c.due_date < ${TODAY}::date`;
  return row?.total ?? 0n;
}
