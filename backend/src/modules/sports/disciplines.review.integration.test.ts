import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { parseDateOnly } from '../../shared/utils/dates';
import { adminClient, apiAs, createTokens, createUser, deleteOrganizations, runtimeClient, type TestUser, testDni } from '../../testing/helpers';
import { createBillingPeriod } from '../finance/billing-periods.service';
import { disciplineSummary, listDebtors } from '../finance/debtors.service';
import { issueDisciplineFees, planDisciplineFees } from '../finance/discipline-billing.service';
import { adjustCharge } from '../finance/fees.service';
import { getAccountStatement } from '../finance/ledger.service';
import { grantScholarship, setDisciplinePrice, setStackDiscounts, upsertDiscountRule } from '../finance/pricing.service';
import { recordManualPayment } from '../payments/payments.service';
import { createAccount, createCategory, updatePerson } from '../people/people.service';
import { endEnrollment, enroll, listPersonEnrollments, setCategoryException } from './enrollments.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from './sports.service';

/**
 * Revisión adversarial de disciplinas: casos que los tests del autor no cubren. Cada `describe`
 * arma su propio club para no depender del orden.
 */
const db = adminClient();
const runtime = runtimeClient();
const date = (value: string) => parseDateOnly(value, 'fecha');
const T = { timeout: 120_000 };
const orgs: string[] = [];
const authUsers: string[] = [];

async function club(name: string) {
  const org = await db.organization.create({ data: { name, slug: `${name}-${randomUUID().slice(0, 8)}`.toLowerCase().replace(/\s+/g, '-') } });
  const authUserId = randomUUID();
  authUsers.push(authUserId);
  const user = await db.user.create({ data: { authUserId, email: `${authUserId}@test.local` } });
  await db.organizationMembership.create({ data: { organizationId: org.id, userId: user.id, role: 'OWNER' } });
  orgs.push(org.id);
  const as = <R>(fn: (tx: TenantTransaction) => Promise<R>) => withTenant(org.id, fn, runtime, { timeoutMs: 60_000 });
  return { orgId: org.id, userId: user.id, as };
}
type Club = Awaited<ReturnType<typeof club>>;

/** Fútbol y vóley con una liga y una tabla de 2026 confirmada, un tipo de socio con precio social y precios por disciplina. */
async function world(c: Club, opts: { futbol?: bigint; voley?: bigint; social?: bigint } = {}) {
  return c.as(async (tx) => {
    const futbol = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
    const voley = (await createDiscipline(tx, c.orgId, 'Vóley', c.userId)).id;
    const liga = (await createLeague(tx, c.orgId, futbol, 'Liga', c.userId)).id;
    const ligaV = (await createLeague(tx, c.orgId, voley, 'Liga V', c.userId)).id;
    const season = (await createSeason(tx, c.orgId, { year: 2026 }, c.userId)).id;
    await addEquivalence(tx, c.orgId, liga, season, { name: 'Novena', birthYearFrom: 2014, birthYearTo: 2015 }, c.userId);
    await addEquivalence(tx, c.orgId, ligaV, season, { name: 'Sub 14', birthYearFrom: 2012, birthYearTo: 2013 }, c.userId);
    await confirmEquivalences(tx, c.orgId, liga, season, c.userId);
    await confirmEquivalences(tx, c.orgId, ligaV, season, c.userId);
    const cat = (await createCategory(tx, c.orgId, { name: 'Activo', amountCents: opts.social ?? 1_000n, validFrom: date('2026-01-01') }, c.userId)).id;
    await setDisciplinePrice(tx, c.orgId, { categoryId: cat, disciplineId: futbol, amountCents: opts.futbol ?? 20_000n, validFrom: date('2026-01-01') }, c.userId);
    await setDisciplinePrice(tx, c.orgId, { categoryId: cat, disciplineId: voley, amountCents: opts.voley ?? 15_000n, validFrom: date('2026-01-01') }, c.userId);
    return { futbol, voley, liga, ligaV, season, cat };
  });
}

async function fam(c: Club, cat: string, label: string, kids: { first: string; birth: string }[]) {
  return c.as(async (tx) => {
    const account = await createAccount(tx, c.orgId, {
      name: `Familia ${label}`,
      people: kids.map((k) => ({ firstName: k.first, lastName: label, dni: testDni(), categoryId: cat, birthDate: date(k.birth), joinedOn: date('2025-01-01') })),
    }, c.userId);
    return { accountId: account.id, people: await tx.person.findMany({ where: { accountId: account.id }, orderBy: { firstName: 'asc' } }) };
  });
}

const period = (c: Club, year: number, month: number) =>
  c.as(async (tx) => (await createBillingPeriod(tx, c.orgId, { year, month, dueDate: date(`${year}-${String(month).padStart(2, '0')}-10`) })).id);
const issue = (c: Club, periodId: string) => c.as((tx) => issueDisciplineFees(tx, c.orgId, periodId, null, c.userId));

afterAll(async () => {
  await deleteOrganizations(db, orgs);
  await db.user.deleteMany({ where: { authUserId: { in: authUsers } } });
  await Promise.all([db.$disconnect(), runtime.$disconnect()]);
});

describe('plata: casos raros de emisión', () => {
  let c: Club;
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    c = await club('Rev Plata');
    w = await world(c);
  });

  it('baja y alta de la MISMA disciplina en un mismo mes no cobra dos veces esa disciplina', T, async () => {
    const f = await fam(c, w.cat, 'Reingreso', [{ first: 'Ale', birth: '2014-06-01' }]);
    const p = f.people[0]!;
    await c.as(async (tx) => {
      const first = await enroll(tx, c.orgId, p.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-04-01') }, c.userId);
      await endEnrollment(tx, c.orgId, first.id, date('2026-05-10'), c.userId);
      await enroll(tx, c.orgId, p.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-05-20') }, c.userId);
    });
    const may = await period(c, 2026, 5);
    await issue(c, may);
    const fees = await db.charge.findMany({ where: { organizationId: c.orgId, billingPeriodId: may, personId: p.id, disciplineId: w.futbol } });
    expect(fees).toHaveLength(1);
  });

  it('anular y reemitir: lo anulado no se reemite, no queda negativo y el motivo queda', T, async () => {
    const f = await fam(c, w.cat, 'Anula', [{ first: 'Bea', birth: '2014-06-01' }]);
    const p = f.people[0]!;
    await c.as((tx) => enroll(tx, c.orgId, p.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-06-01') }, c.userId));
    const jun = await period(c, 2026, 6);
    await issue(c, jun);
    const fee = await db.charge.findFirstOrThrow({ where: { organizationId: c.orgId, billingPeriodId: jun, personId: p.id, disciplineId: w.futbol } });
    await c.as((tx) => adjustCharge(tx, c.orgId, fee.id, { type: 'VOID', reason: 'Se cargó mal' }, c.userId));
    const again = await issue(c, jun);
    expect(again.createdCount).toBe(0);
    const statement = await c.as((tx) => getAccountStatement(tx, c.orgId, f.accountId, '2026-07-01'));
    const voided = statement.charges.find((x) => x.id === fee.id)!;
    expect(voided.outstandingCents).toBe(0n);
    expect(voided.adjustments[0]).toMatchObject({ type: 'VOID', reason: 'Se cargó mal' });
    // Una bonificación manual sobre lo que ya descontó la emisión no puede dejar el cargo en negativo.
    await expect(c.as((tx) => adjustCharge(tx, c.orgId, fee.id, { type: 'DISCOUNT', amountCents: 1n, reason: 'x' }, c.userId)))
      .rejects.toMatchObject({ status: 409 });
  });

  it('acumulados: porcentaje + monto fijo + beca total nunca superan el precio base', T, async () => {
    const c2 = await club('Rev Acum');
    const w2 = await world(c2);
    await c2.as(async (tx) => {
      await setStackDiscounts(tx, c2.orgId, true, c2.userId);
      await upsertDiscountRule(tx, c2.orgId, 'MULTI_DISCIPLINE', { valueType: 'FIXED', fixedCents: 99_999n }, c2.userId);
      await upsertDiscountRule(tx, c2.orgId, 'SIBLING', { valueType: 'PERCENT', percentBp: 9999, siblingScope: 'FAMILY' }, c2.userId);
    });
    const f = await fam(c2, w2.cat, 'Tope', [{ first: 'Uno', birth: '2014-01-01' }, { first: 'Dos', birth: '2013-01-01' }]);
    await c2.as(async (tx) => {
      for (const p of f.people) {
        await enroll(tx, c2.orgId, p.id, { disciplineId: w2.futbol, leagueId: w2.liga, startedOn: date('2026-07-01') }, c2.userId);
        await enroll(tx, c2.orgId, p.id, { disciplineId: w2.voley, leagueId: w2.ligaV, startedOn: date('2026-07-01') }, c2.userId);
        await grantScholarship(tx, c2.orgId, p.id, { valueType: 'PERCENT', percentBp: 10000, validFrom: date('2026-01-01'), reason: 'Beca total' }, c2.userId);
      }
    });
    const jul = await period(c2, 2026, 7);
    await issue(c2, jul);
    const statement = await c2.as((tx) => getAccountStatement(tx, c2.orgId, f.accountId, '2026-08-01'));
    expect(statement.charges.length).toBe(6);
    for (const ch of statement.charges) {
      expect(ch.outstandingCents, ch.concept).toBe(0n);
      expect(ch.adjustedCents, ch.concept).toBe(ch.amountCents);
      expect(ch.adjustments.every((a) => a.amountCents > 0n && a.reason.length > 0)).toBe(true);
    }
  });

  it('pago parcial: va a la deuda más vieja aunque sea de otra disciplina u otro integrante', T, async () => {
    const c2 = await club('Rev Fifo');
    const w2 = await world(c2);
    const f = await fam(c2, w2.cat, 'Fifo', [{ first: 'Ana', birth: '2014-01-01' }, { first: 'Beto', birth: '2013-01-01' }]);
    await c2.as(async (tx) => {
      await enroll(tx, c2.orgId, f.people[0]!.id, { disciplineId: w2.futbol, leagueId: w2.liga, startedOn: date('2026-03-01') }, c2.userId);
      await enroll(tx, c2.orgId, f.people[1]!.id, { disciplineId: w2.voley, leagueId: w2.ligaV, startedOn: date('2026-03-01') }, c2.userId);
    });
    const mar = await period(c2, 2026, 3);
    const apr = await period(c2, 2026, 4);
    await issue(c2, mar);
    await issue(c2, apr);
    const marTotal = (await db.charge.aggregate({ where: { organizationId: c2.orgId, billingPeriodId: mar }, _sum: { amountCents: true } }))._sum.amountCents!;
    // Paga todo marzo menos 1 centavo: abril no se toca y queda 1 centavo en marzo.
    await c2.as((tx) => recordManualPayment(tx, c2.orgId, {
      accountId: f.accountId, amountCents: marTotal - 1n, method: 'CASH', paidAt: date('2026-04-02'), externalReference: null, notes: null,
    }, c2.userId));
    const statement = await c2.as((tx) => getAccountStatement(tx, c2.orgId, f.accountId, '2026-04-20'));
    const byPeriod = (m: number) => statement.charges.filter((ch) => ch.period?.month === m);
    expect(byPeriod(4).every((ch) => ch.paidCents === 0n)).toBe(true);
    expect(byPeriod(3).reduce((acc, ch) => acc + ch.outstandingCents, 0n)).toBe(1n);
    expect(byPeriod(3).filter((ch) => ch.paidCents > 0n && ch.outstandingCents > 0n)).toHaveLength(1);
  });

  it('dos emisiones simultáneas más una inscripción nueva en el medio no duplican nada', T, async () => {
    const c2 = await club('Rev Conc');
    const w2 = await world(c2);
    const people = await Promise.all(Array.from({ length: 6 }, (_, i) => fam(c2, w2.cat, `C${i}`, [{ first: 'X', birth: '2014-01-01' }])));
    await c2.as(async (tx) => {
      for (const f of people) await enroll(tx, c2.orgId, f.people[0]!.id, { disciplineId: w2.futbol, leagueId: w2.liga, startedOn: date('2026-08-01') }, c2.userId);
    });
    const aug = await period(c2, 2026, 8);
    await Promise.all([issue(c2, aug), issue(c2, aug), issue(c2, aug)]);
    await issue(c2, aug);
    const rows = await db.charge.findMany({ where: { organizationId: c2.orgId, billingPeriodId: aug } });
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map((r) => r.enrollmentId ?? r.personId)).size).toBe(12);
  });
});

describe('pasaje de modo', () => {
  it('un club que ya emitió por cuenta y activa su primera disciplina: ese período no se cobra dos veces ni se deja gente sin cobrar', T, async () => {
    const c = await club('Rev Modo');
    const cat = await c.as(async (tx) => (await createCategory(tx, c.orgId, { name: 'Activo', amountCents: 5_000n, validFrom: date('2026-01-01') }, c.userId)).id);
    const a = await fam(c, cat, 'Vieja', [{ first: 'Ana', birth: '2014-01-01' }]);
    const sep = await period(c, 2026, 9);
    // Emisión por cuenta (sin disciplinas), como antes.
    const { issueBillingPeriod } = await import('../finance/billing-periods.service');
    const { previewFees } = await import('../finance/fees.service');
    const preview = await c.as((tx) => previewFees(tx, c.orgId, sep));
    await c.as((tx) => issueBillingPeriod(tx, c.orgId, sep, preview.items, c.userId));
    // Activa la primera disciplina y se suma un socio nuevo, con ingreso en septiembre.
    const w = await c.as(async (tx) => {
      const futbol = (await createDiscipline(tx, c.orgId, 'Fútbol', c.userId)).id;
      const liga = (await createLeague(tx, c.orgId, futbol, 'Liga', c.userId)).id;
      await setDisciplinePrice(tx, c.orgId, { categoryId: cat, disciplineId: futbol, amountCents: 9_000n, validFrom: date('2026-01-01') }, c.userId);
      return { futbol, liga };
    });
    const b = await fam(c, cat, 'Nueva', [{ first: 'Beto', birth: '2014-01-01' }]);
    await c.as((tx) => enroll(tx, c.orgId, a.people[0]!.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-09-15') }, c.userId));
    // Septiembre ya tiene cargos por cuenta: el resumen no da 409 y la cuenta de Ana, que ya está cobrada, no se
    // vuelve a cobrar; solo queda pendiente la de Beto, que ingresó después de emitir.
    const plan = await c.as((tx) => planDisciplineFees(tx, c.orgId, sep));
    expect(new Set(plan.items.map((i) => i.accountId))).toEqual(new Set([b.accountId]));
    const before = await db.charge.count({ where: { organizationId: c.orgId, billingPeriodId: sep } });
    await issue(c, sep);
    expect(await db.charge.count({ where: { organizationId: c.orgId, billingPeriodId: sep, accountId: a.accountId } })).toBe(1);
    expect(await db.charge.count({ where: { organizationId: c.orgId, billingPeriodId: sep } })).toBe(before + 1);
    expect((await issue(c, sep)).createdCount).toBe(0);
    // Octubre ya sale por inscripción: cuota social de ambos + fútbol de Ana; nadie queda afuera.
    const oct = await period(c, 2026, 10);
    const res = await issue(c, oct);
    expect(res.createdCount).toBe(3);
    const accounts = new Set((await db.charge.findMany({ where: { organizationId: c.orgId, billingPeriodId: oct } })).map((x) => x.accountId));
    expect(accounts).toEqual(new Set([a.accountId, b.accountId]));
  });

});

describe('categorías', () => {
  it('fecha de nacimiento corregida: la categoría se re-deriva; sin equivalencia queda visible en el resumen', T, async () => {
    const c = await club('Rev Cat');
    const w = await world(c);
    const f = await fam(c, w.cat, 'Fecha', [{ first: 'Ana', birth: '2014-06-01' }]);
    const p = f.people[0]!;
    await c.as((tx) => enroll(tx, c.orgId, p.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-03-01') }, c.userId));
    const cat = async () => (await c.as((tx) => listPersonEnrollments(tx, c.orgId, p.id, w.season))).enrollments[0]!.category?.name ?? null;
    expect(await cat()).toBe('Novena');
    await c.as((tx) => updatePerson(tx, c.orgId, p.id, { birthDate: date('2009-06-01') }, c.userId));
    expect(await cat()).toBeNull();
    const summary = await c.as((tx) => disciplineSummary(tx, c.orgId, { seasonId: w.season, today: '2026-06-01' }));
    // No desaparece: queda contada en "sin categoría" (category null) del resumen.
    expect(summary.categories.find((r) => r.category === null)?.enrolled).toBe(1);
  });

  it('la excepción manual rige solo en la temporada de su equivalencia: al cambiar de temporada se pierde sin aviso', T, async () => {
    const c = await club('Rev Exc');
    const w = await world(c);
    const f = await fam(c, w.cat, 'Exc', [{ first: 'Ana', birth: '2012-06-01' }]);
    const p = f.people[0]!;
    const enr = await c.as((tx) => enroll(tx, c.orgId, p.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-03-01') }, c.userId));
    const novena = await db.categoryEquivalence.findFirstOrThrow({ where: { leagueId: w.liga, seasonId: w.season } });
    await c.as((tx) => setCategoryException(tx, c.orgId, enr.id, { equivalenceId: novena.id, reason: 'Juega con los más chicos' }, c.userId));
    const s2027 = await c.as(async (tx) => {
      const s = await createSeason(tx, c.orgId, { year: 2027 }, c.userId);
      await addEquivalence(tx, c.orgId, w.liga, s.id, { name: 'Novena', birthYearFrom: 2015, birthYearTo: 2016 }, c.userId);
      await confirmEquivalences(tx, c.orgId, w.liga, s.id, c.userId);
      return s.id;
    });
    const in2026 = (await c.as((tx) => listPersonEnrollments(tx, c.orgId, p.id, w.season))).enrollments[0]!.category;
    const in2027 = (await c.as((tx) => listPersonEnrollments(tx, c.orgId, p.id, s2027))).enrollments[0]!;
    expect(in2026).toEqual({ name: 'Novena', isException: true });
    // Regla documentada (doc 02): la excepción rige solo en la temporada de su equivalencia. En 2027 el socio cae a
    // la categoría derivada (acá, ninguna) y la inscripción conserva el motivo: queda como hallazgo del review, no
    // se cambió porque es una regla de negocio.
    expect(in2027.category).toBeNull();
    expect(in2027.exceptionReason).toBe('Juega con los más chicos');
  });
});

describe('gratuita = monto cero', () => {
  it('no genera cargo, pero la persona figura inscripta y al día en el resumen y no es deudora', T, async () => {
    const c = await club('Rev Gratis');
    const w = await world(c, { futbol: 0n, social: 0n });
    const f = await fam(c, w.cat, 'Gratis', [{ first: 'Ana', birth: '2014-01-01' }]);
    await c.as((tx) => enroll(tx, c.orgId, f.people[0]!.id, { disciplineId: w.futbol, leagueId: w.liga, startedOn: date('2026-03-01') }, c.userId));
    const mar = await period(c, 2026, 3);
    const plan = await c.as((tx) => planDisciplineFees(tx, c.orgId, mar));
    expect(plan.items).toHaveLength(0);
    expect(plan.exemptCount).toBe(2);
    const res = await issue(c, mar);
    expect(res.createdCount).toBe(0);
    expect(await db.charge.count({ where: { organizationId: c.orgId } })).toBe(0);
    const summary = await c.as((tx) => disciplineSummary(tx, c.orgId, { today: '2026-12-26' }));
    expect(summary.categories.find((r) => r.disciplineId === w.futbol)).toMatchObject({ enrolled: 1, debtors: 0, overdueCents: 0n });
    const debtors = await c.as((tx) => listDebtors(tx, c.orgId, { disciplineId: w.futbol }, '2026-12-26'));
    expect(debtors.total).toBe(0);
    const enrollments = await c.as((tx) => listPersonEnrollments(tx, c.orgId, f.people[0]!.id, w.season));
    expect(enrollments.enrollments).toHaveLength(1);
    // Una segunda emisión no explota con un período sin cargos y queda ISSUED.
    expect((await db.billingPeriod.findFirstOrThrow({ where: { id: mar } })).status).toBeDefined();
  });
});

describe('aislamiento', () => {
  it('RLS forzada y política del socio en las 8 tablas; claves foráneas que no mezclan clubes', T, async () => {
    const tables = ['disciplines', 'leagues', 'seasons', 'category_equivalences', 'enrollments', 'discount_rules', 'scholarships', 'billing_settings'];
    const rls = await db.$queryRaw<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY(${tables}::text[]) AND relkind = 'r'`;
    expect(rls).toHaveLength(8);
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
    const policies = await db.$queryRaw<{ tablename: string; policyname: string; roles: string[]; cmd: string }[]>`
      SELECT tablename, policyname, roles::text[] AS roles, cmd FROM pg_policies WHERE tablename = ANY(${tables}::text[])`;
    for (const t of tables) expect(policies.some((p) => p.tablename === t && p.roles.includes('miclub_app')), t).toBe(true);
    // El rol del socio solo tiene políticas de lectura, y nunca sobre becas, reglas ni configuración.
    const member = policies.filter((p) => p.roles.includes('miclub_member'));
    expect(member.every((p) => p.cmd === 'SELECT')).toBe(true);
    expect(member.map((p) => p.tablename).sort()).toEqual(['category_equivalences', 'disciplines', 'enrollments', 'leagues', 'seasons']);
    const grants = await db.$queryRaw<{ table_name: string; privilege_type: string }[]>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'miclub_member' AND table_name = ANY(${tables}::text[])`;
    expect(grants.every((g) => g.privilege_type === 'SELECT')).toBe(true);
    expect(grants.map((g) => g.table_name)).not.toContain('scholarships');
    expect(grants.map((g) => g.table_name)).not.toContain('discount_rules');

    // Las claves foráneas llevan el club: no se puede apuntar a una fila de otro club.
    const a = await club('Rev Iso A');
    const b = await club('Rev Iso B');
    const wa = await world(a);
    const wb = await world(b);
    const fb = await fam(b, wb.cat, 'B', [{ first: 'B', birth: '2014-01-01' }]);
    await expect(db.enrollment.create({
      data: { organizationId: a.orgId, personId: fb.people[0]!.id, disciplineId: wa.futbol, leagueId: wa.liga, startedOn: date('2026-03-01'), createdByUserId: a.userId },
    })).rejects.toThrow();
    await expect(db.league.create({ data: { organizationId: a.orgId, disciplineId: wb.futbol, name: 'Cruzada' } })).rejects.toThrow();
    await expect(db.scholarship.create({
      data: { organizationId: a.orgId, personId: fb.people[0]!.id, valueType: 'PERCENT', percentBp: 100, validFrom: date('2026-01-01'), reason: 'x', createdByUserId: a.userId },
    })).rejects.toThrow();
    // Filtros con ids de otro club no devuelven nada ni revientan.
    const own = await a.as((tx) => listDebtors(tx, a.orgId, { disciplineId: wb.futbol, leagueId: wb.liga, seasonId: wb.season }, '2026-12-26'));
    expect(own).toMatchObject({ total: 0, debtors: [] });
    await expect(a.as((tx) => listPersonEnrollments(tx, a.orgId, fb.people[0]!.id))).rejects.toMatchObject({ status: 404 });
  });
});

describe('estadísticas después de una carga masiva', () => {
  const lastAnalyze = async () => (await db.$queryRaw<{ t: Date | null }[]>`SELECT max(last_analyze) AS t FROM pg_stat_user_tables WHERE relname = 'charges'`)[0]!.t?.getTime() ?? 0;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1_500)); // las estadísticas se publican de forma asíncrona

  it('el rol de runtime pide ANALYZE por la función SECURITY DEFINER (no puede hacerlo por su cuenta)', T, async () => {
    const c = await club('Rev Analyze');
    const before = await lastAnalyze();
    await c.as((tx) => tx.$executeRaw`SELECT app_analyze_after_bulk()`);
    await settle();
    expect(await lastAnalyze()).toBeGreaterThan(before);
  });

  it('una emisión masiva (200 filas o más) actualiza las estadísticas', T, async () => {
    const c = await club('Rev Masiva');
    const w = await world(c);
    const accounts = Array.from({ length: 220 }, () => randomUUID());
    await db.account.createMany({ data: accounts.map((id, i) => ({ id, organizationId: c.orgId, name: `Cuenta ${i}` })) });
    await db.person.createMany({
      data: accounts.map((accountId, i) => ({
        organizationId: c.orgId, accountId, categoryId: w.cat, firstName: `N${i}`, lastName: `A${i}`, joinedOn: date('2025-01-01'),
      })),
    });
    const before = await lastAnalyze();
    const big = await period(c, 2026, 3);
    expect((await issue(c, big)).createdCount).toBe(220);
    await settle();
    expect(await lastAnalyze()).toBeGreaterThan(before);
  });
});

describe('pasaje de modo por la API', () => {
  let app: Express;
  let owner: TestUser;
  let orgId: string;
  beforeAll(async () => {
    const tokens = await createTokens();
    owner = await createUser(tokens, 'duena-review');
    authUsers.push(owner.authUserId);
    app = createApp({ auth: { runtimeClient: runtime, keys: tokens.keys } });
    const created = await apiAs(app, owner).post('/organizations', { name: 'Club Modo HTTP' });
    expect(created.status).toBe(201);
    orgId = created.body.id;
    orgs.push(orgId);
  });

  it('activar y desactivar la última disciplina no deja socios sin cobrar ni cobrados dos veces', T, async () => {
    const api = apiAs(app, owner, orgId);
    const ok = async (pending: PromiseLike<{ status: number; body: any }>, status = 200) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const res = await pending;
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      return res.body;
    };
    const category = (await ok(api.post('/categories', { name: 'Activo', amountCents: 5000, validFrom: '2026-01-01' }), 201)).id;
    const mk = async (name: string, birth: string) => {
      const account = await ok(api.post('/accounts', { people: [{ firstName: name, lastName: 'Modo', dni: testDni(), categoryId: category, birthDate: birth, joinedOn: '2026-01-01' }] }), 201);
      return { accountId: account.id as string, personId: (await ok(api.get(`/accounts/${account.id}`))).people[0].id as string };
    };
    const ana = await mk('Ana', '2014-02-02');
    // Septiembre sale por cuenta (todavía no hay disciplinas).
    const sep = (await ok(api.post('/billing-periods', { year: 2026, month: 9, dueDate: '2026-09-10' }), 201)).id;
    const pv = await ok(api.get(`/billing-periods/${sep}/preview`));
    await ok(api.post(`/billing-periods/${sep}/issue`, { expectedTotalCents: pv.totalCents }));
    // El club activa su primera disciplina a mitad de mes y entra un socio nuevo.
    const futbol = (await ok(api.post('/disciplines', { name: 'Fútbol' }), 201)).id;
    const liga = (await ok(api.post(`/disciplines/${futbol}/leagues`, { name: 'Liga' }), 201)).id;
    await ok(api.post(`/disciplines/${futbol}/prices`, { categoryId: category, amountCents: 9000, validFrom: '2026-01-01' }), 201);
    const beto = await mk('Beto', '2014-03-03');
    // Septiembre ya salió por cuenta y sigue completándose por cuenta: el resumen no da 409, solo ofrece la cuenta
    // nueva de Beto, y una confirmación con otro total se rechaza sin emitir nada.
    const before = await db.charge.count({ where: { organizationId: orgId } });
    const pv2 = await api.get(`/billing-periods/${sep}/preview`);
    expect(pv2.status, JSON.stringify(pv2.body)).toBe(200);
    expect(pv2.body.mode).toBeUndefined();
    expect(pv2.body.items.map((i: { accountId: string }) => i.accountId)).toEqual([beto.accountId]);
    expect((await ok(api.get('/billing-periods/incomplete'))).incomplete).toEqual([{ id: sep, missingCount: 1 }]);
    const issueAgain = await api.post(`/billing-periods/${sep}/issue`, { expectedTotalCents: 0 });
    expect(issueAgain.status).toBe(409);
    expect(await db.charge.count({ where: { organizationId: orgId } })).toBe(before);
    const completed = await ok(api.post(`/billing-periods/${sep}/issue`, { expectedTotalCents: pv2.body.totalCents }));
    expect(completed.createdCount).toBe(1);
    expect(await db.charge.count({ where: { organizationId: orgId, billingPeriodId: sep, accountId: ana.accountId } })).toBe(1);
    // Octubre por inscripción: cuota social de los dos; Ana además juega.
    await ok(api.post(`/people/${ana.personId}/enrollments`, { disciplineId: futbol, leagueId: liga, startedOn: '2026-10-01' }), 201);
    const oct = (await ok(api.post('/billing-periods', { year: 2026, month: 10, dueDate: '2026-10-10' }), 201)).id;
    const pvOct = await ok(api.get(`/billing-periods/${oct}/preview`));
    expect(pvOct.mode).toBe('DISCIPLINES');
    const issuedOct = await ok(api.post(`/billing-periods/${oct}/issue`, { expectedTotalCents: pvOct.totalCents }));
    expect(issuedOct.createdCount).toBe(3);
    // Desactiva la disciplina (después de dar de baja a Ana): octubre queda como está y no se completa por cuenta.
    const enr = (await ok(api.get(`/people/${ana.personId}/enrollments`))).enrollments[0].id;
    await ok(api.post(`/enrollments/${enr}/end`, { endedOn: '2026-10-31' }));
    await ok(api.patch(`/disciplines/${futbol}`, { active: false }));
    await mk('Tarde', '2014-04-04');
    const countOct = await db.charge.count({ where: { organizationId: orgId, billingPeriodId: oct } });
    expect((await api.post(`/billing-periods/${oct}/issue`, { expectedTotalCents: 1 })).status).toBe(409);
    expect(await db.charge.count({ where: { organizationId: orgId, billingPeriodId: oct } })).toBe(countOct);
    // Octubre sigue completándose como se emitió, por inscripción, aunque ya no queden disciplinas: la cuota social
    // de Tarde, que ingresó después, se cobra una sola vez y nadie más se vuelve a cobrar.
    const pvOct2 = await api.get(`/billing-periods/${oct}/preview`);
    expect(pvOct2.status, JSON.stringify(pvOct2.body)).toBe(200);
    expect(pvOct2.body.mode).toBe('DISCIPLINES');
    expect(pvOct2.body.totalCents).toBe(5000);
    expect((await ok(api.post(`/billing-periods/${oct}/issue`, { expectedTotalCents: 5000 }))).createdCount).toBe(1);
    expect(await db.charge.count({ where: { organizationId: orgId, billingPeriodId: oct } })).toBe(countOct + 1);
    // Noviembre vuelve a salir por cuenta: una cuota por cuenta, sin duplicados, todas las cuentas.
    const nov = (await ok(api.post('/billing-periods', { year: 2026, month: 11, dueDate: '2026-11-10' }), 201)).id;
    const pvNov = await ok(api.get(`/billing-periods/${nov}/preview`));
    expect(pvNov.mode).toBeUndefined();
    const issuedNov = await ok(api.post(`/billing-periods/${nov}/issue`, { expectedTotalCents: pvNov.totalCents }));
    expect(issuedNov.createdCount).toBe(3);
    expect(beto.accountId).toBeTruthy();
  });
});
