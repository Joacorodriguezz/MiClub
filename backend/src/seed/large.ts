import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { analyzeAfterBulk } from '../infrastructure/database/stats';
import { withTenant } from '../infrastructure/database/tenant';
import { createBillingPeriod } from '../modules/finance/billing-periods.service';
import { issueDisciplineFees } from '../modules/finance/discipline-billing.service';
import { allocateOpenBalances } from '../modules/finance/ledger.service';
import { setDisciplinePrice, upsertDiscountRule } from '../modules/finance/pricing.service';
import { addTransfers } from '../modules/payments/transfers.service';
import { createCategory } from '../modules/people/people.service';
import { addEquivalence, confirmEquivalences, createDiscipline, createLeague, createSeason } from '../modules/sports/sports.service';
import { todayInArgentina } from '../shared/utils/dates';

/**
 * Club grande de demostración y de medición: 1.800 socios inventados, 6 disciplinas, 45 categorías en
 * ligas donde el mismo nombre corresponde a años distintos, becas y ~500 deudores. Nueve de cada diez cuentas son
 * de una sola persona; el resto, grupos de dos o tres.
 *
 * - Reproducible: el mismo `seed` da los mismos datos (nombres, años, inscripciones, pagos), y los ids
 *   salen de un hash del seed y un contador, no de `random()`.
 * - Idempotente: si el club ya tiene disciplinas no hace nada.
 * - Pasa por los servicios de la API (`withTenant`, emisión real); solo el padrón y las inscripciones
 *   se cargan en bloque, porque son decenas de miles de filas.
 */
export interface LargeSeedOptions {
  /** Cantidad de socios. Por defecto 1.800. */
  members?: number;
  /** Semilla del generador. Por defecto 2026. */
  seed?: number;
  /** "Hoy" (YYYY-MM-DD, Argentina). Por defecto, la fecha actual. */
  today?: string;
  /** Meses emitidos hacia atrás desde hoy, incluido el actual. Por defecto 4. */
  months?: number;
  /** Corre ANALYZE al terminar (por defecto sí). Apagado, deja las tablas sin estadísticas: sirve para medir ese caso. */
  analyze?: boolean;
}

export interface LargeSeedResult {
  skipped: boolean;
  members: number;
  accounts: number;
  enrollments: number;
  charges: number;
  periods: string[];
  /** Milisegundos que tomó emitir cada período (el trabajo que mide el PR). */
  issueMs: number[];
}

const SEED_TX_MS = 600_000;
const day = (year: number, month: number, date: number) => new Date(Date.UTC(year, month - 1, date));

/** PRNG mulberry32: chico, rápido y determinista. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

const FIRST = ['Ana', 'Luis', 'Marta', 'Juan', 'Sofía', 'Pedro', 'Elena', 'Bruno', 'Carla', 'Hugo', 'Irene', 'Nicolás', 'Lucía', 'Mateo', 'Julia', 'Tomás', 'Valentina', 'Facundo', 'Camila', 'Santiago', 'Agustina', 'Lautaro', 'Micaela', 'Joaquín', 'Florencia', 'Ramiro'];
const LAST = ['Gómez', 'Pérez', 'Acosta', 'Benítez', 'Sosa', 'Molina', 'Ferreyra', 'Ledesma', 'Ojeda', 'Villalba', 'Rivas', 'Campos', 'Ibarra', 'Funes', 'Paz', 'Quiroga', 'Berti', 'Medina', 'Cabrera', 'Duarte', 'Herrera', 'Luna', 'Navarro', 'Ortiz', 'Peralta', 'Rojas', 'Silva', 'Vega', 'Zárate', 'Aguirre', 'Bravo', 'Correa', 'Díaz', 'Escobar', 'Figueroa', 'Godoy', 'Ríos', 'Sánchez', 'Toledo', 'Urquiza'];

/** Categorías de fútbol, de la más chica a la más grande. En la Federación cada una corresponde a un año más. */
const FOOTBALL = ['Pre-escuela', 'Escuelita', 'Prenovena', 'Novena', 'Octava', 'Séptima', 'Sexta', 'Quinta', 'Cuarta', 'Reserva', 'Primera'];
const BASKET = ['Mini', 'Pre-mini', 'U11', 'U13', 'U15', 'U17', 'U19', 'Primera'];
const VOLLEY = ['Sub 12', 'Sub 14', 'Sub 16', 'Sub 18', 'Mayores', 'Veteranas'];
const HOCKEY = ['Sexta', 'Quinta', 'Cuarta', 'Tercera', 'Primera'];
/** Un grupo que está siempre: una madre y dos hijos que deben. Es el del usuario `familia.gransur`. */
export const LARGE_FAMILY_NAMES = ['Valentina', 'Juan', 'Bruno'] as const;
const LARGE_FAMILY_YEARS = [1984, 2013, 2016] as const;

const SWIM = ['Escuela', 'Pre-competitiva', 'Competitiva', 'Master'];

interface Plan {
  name: string;
  /** Meses de cobro (null = todo el año). */
  months: number[] | null;
  /** Precio por tipo de socio, en centavos: Activo, Cadete. */
  prices: { activo: bigint; cadete: bigint; vitalicio: bigint };
  leagues: { name: string; categories: readonly string[]; firstYear: number; width: number }[];
}

const MARCH_DEC = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Disciplinas: la tabla de años de 2026. `firstYear` es el año de nacimiento de la categoría más chica. */
const PLAN: Plan[] = [
  {
    name: 'Fútbol', months: MARCH_DEC, prices: { activo: 2_000_000n, cadete: 1_400_000n, vitalicio: 1_000_000n },
    leagues: [
      { name: 'Liga Regional', categories: FOOTBALL, firstYear: 2020, width: 1 },
      { name: 'Federación', categories: FOOTBALL, firstYear: 2021, width: 1 },
    ],
  },
  { name: 'Básquet', months: MARCH_DEC, prices: { activo: 1_800_000n, cadete: 1_200_000n, vitalicio: 900_000n }, leagues: [{ name: 'Liga Metropolitana', categories: BASKET, firstYear: 2019, width: 2 }] },
  { name: 'Vóley', months: MARCH_DEC, prices: { activo: 1_500_000n, cadete: 1_000_000n, vitalicio: 700_000n }, leagues: [{ name: 'Liga de Vóley', categories: VOLLEY, firstYear: 2014, width: 2 }] },
  { name: 'Hockey', months: [3, 4, 5, 6, 7, 8, 9, 10, 11], prices: { activo: 1_700_000n, cadete: 1_100_000n, vitalicio: 800_000n }, leagues: [{ name: 'Liga de Hockey', categories: HOCKEY, firstYear: 2016, width: 3 }] },
  { name: 'Natación', months: null, prices: { activo: 1_300_000n, cadete: 900_000n, vitalicio: 600_000n }, leagues: [{ name: 'Federación de Natación', categories: SWIM, firstYear: 2016, width: 4 }] },
  { name: 'Taller de ajedrez', months: null, prices: { activo: 0n, cadete: 0n, vitalicio: 0n }, leagues: [{ name: 'Taller libre', categories: [], firstYear: 2000, width: 1 }] },
];

export async function seedLargeClub(
  client: PrismaClient,
  organizationId: string,
  actorUserId: string,
  options: LargeSeedOptions = {},
): Promise<LargeSeedResult> {
  const members = options.members ?? 1800;
  const seed = options.seed ?? 2026;
  const today = options.today ?? todayInArgentina();
  const monthsBack = options.months ?? 4;
  const rng = prng(seed);
  let counter = 0;
  const id = (): string => {
    const h = createHash('md5').update(`${seed}:${organizationId}:${counter++}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const [thisYear, thisMonth] = today.split('-').map(Number) as [number, number];
  const run = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant(organizationId, fn, client, { timeoutMs: SEED_TX_MS });

  if (await run((tx) => tx.discipline.count({ where: { organizationId } })) > 0) {
    return { skipped: true, members: 0, accounts: 0, enrollments: 0, charges: 0, periods: [], issueMs: [] };
  }

  // 1. Configuración: tipos de socio, disciplinas, ligas, temporada, tablas de equivalencias, precios y descuentos.
  const joinedOn = day(thisYear - 1, 3, 1);
  const config = await run(async (tx) => {
    const cats = {} as Record<'activo' | 'cadete' | 'vitalicio', string>;
    for (const [key, name, amount] of [['activo', 'Activo', 500_000n], ['cadete', 'Cadete', 300_000n], ['vitalicio', 'Vitalicio', 0n]] as const) {
      cats[key] = (await createCategory(tx, organizationId, { name, amountCents: amount, validFrom: joinedOn }, actorUserId)).id;
    }
    const season = await createSeason(tx, organizationId, { year: thisYear }, actorUserId);
    const disciplines: { id: string; name: string; leagues: { id: string; width: number; firstYear: number; categories: readonly string[] }[] }[] = [];
    for (const plan of PLAN) {
      const discipline = await createDiscipline(tx, organizationId, plan.name, actorUserId);
      const leagues: (typeof disciplines)[number]['leagues'] = [];
      for (const spec of plan.leagues) {
        const league = await createLeague(tx, organizationId, discipline.id, spec.name, actorUserId);
        // La tabla se arma con el servicio de la API y se confirma como lo haría el club.
        for (const [i, name] of spec.categories.entries()) {
          const from = spec.firstYear - (i + 1) * spec.width + 1;
          await addEquivalence(tx, organizationId, league.id, season.id, { name, birthYearFrom: from, birthYearTo: from + spec.width - 1 }, actorUserId);
        }
        if (spec.categories.length > 0) await confirmEquivalences(tx, organizationId, league.id, season.id, actorUserId);
        leagues.push({ id: league.id, width: spec.width, firstYear: spec.firstYear, categories: spec.categories });
      }
      for (const [key, categoryId] of Object.entries(cats) as ['activo' | 'cadete' | 'vitalicio', string][]) {
        await setDisciplinePrice(tx, organizationId, {
          categoryId, disciplineId: discipline.id, amountCents: plan.prices[key], validFrom: joinedOn, months: plan.months,
        }, actorUserId);
      }
      disciplines.push({ id: discipline.id, name: plan.name, leagues });
    }
    await upsertDiscountRule(tx, organizationId, 'MULTI_DISCIPLINE', { valueType: 'PERCENT', percentBp: 1000 }, actorUserId);
    await upsertDiscountRule(tx, organizationId, 'SIBLING', { valueType: 'PERCENT', percentBp: 1500, siblingScope: 'FAMILY' }, actorUserId);
    return { cats, disciplines, seasonId: season.id };
  });

  // 2. Padrón: casi todos tienen su propia cuenta; una de cada diez la comparten dos o tres.
  const accounts: { id: string; name: string; phone: string | null }[] = [];
  const people: {
    id: string; accountId: string; categoryId: string; firstName: string; lastName: string; dni: string; birthDate: Date; joinedOn: Date;
    phone?: string; email?: string; emergencyName?: string; emergencyRelation?: string; emergencyPhone?: string;
  }[] = [];
  const taken = new Set<number>();
  /** El DNI va con la edad: unos 13,5 millones para quien nació en 1960 y 740.000 más por año. */
  const dniFor = (year: number): string => {
    for (;;) {
      const dni = 13_500_000 + (year - 1960) * 740_000 + rng.int(0, 739_999);
      if (!taken.has(dni)) return taken.add(dni), String(dni);
    }
  };
  while (people.length < members) {
    const fixed = accounts.length === 0 && members >= LARGE_FAMILY_NAMES.length;
    const last = rng.pick(LAST);
    const size = fixed ? LARGE_FAMILY_NAMES.length : Math.min(members - people.length, rng.next() < 0.9 ? 1 : rng.next() < 0.6 ? 2 : 3);
    const accountId = id();
    accounts.push({ id: accountId, name: `Familia ${last}`, phone: rng.next() < 0.04 ? null : `221 ${String(4_000_000 + accounts.length)}` });
    // Nadie comparte el nombre dentro de un grupo.
    const free = [...FIRST];
    const firstPersonIndex = people.length;
    for (let k = 0; k < size; k += 1) {
      const adult = k === 0 && (size === 1 ? rng.next() < 0.38 : true);
      const birthYear = fixed ? LARGE_FAMILY_YEARS[k]! : !adult ? rng.int(2006, 2019) : size === 1 ? rng.int(1960, 1992) : rng.int(1966, 1986);
      const vitalicio = adult && birthYear < 1966 && rng.next() < 0.5;
      people.push({
        id: id(), accountId, firstName: fixed ? LARGE_FAMILY_NAMES[k]! : free.splice(rng.int(0, free.length - 1), 1)[0]!, lastName: last, dni: dniFor(birthYear),
        categoryId: vitalicio ? config.cats.vitalicio : adult ? config.cats.activo : config.cats.cadete,
        birthDate: day(birthYear, rng.int(1, 12), rng.int(1, 28)), joinedOn,
        ...(size > 1 && k > 0 && (firstPersonIndex + k) % 3 === 0 ? { phone: `221 5${String(firstPersonIndex + k).padStart(6, '0')}` } : {}),
        ...((firstPersonIndex + k) % 11 === 0 ? {
          emergencyName: `Contacto ${firstPersonIndex + k}`, emergencyRelation: 'Familiar', emergencyPhone: `221 6${String(firstPersonIndex + k).padStart(6, '0')}`,
        } : {}),
      });
    }
    if (size === 1) accounts.at(-1)!.name = `${last}, ${people.at(-1)!.firstName}`;
  }
  await run(async (tx) => {
    for (let i = 0; i < accounts.length; i += 2000) {
      await tx.account.createMany({ data: accounts.slice(i, i + 2000).map((a) => ({ id: a.id, organizationId, name: a.name, phone: a.phone })) });
    }
    for (let i = 0; i < people.length; i += 2000) {
      await tx.person.createMany({ data: people.slice(i, i + 2000).map((p) => ({ ...p, organizationId })) });
    }
  });

  // 3. Inscripciones: los chicos juegan al fútbol (en una de las dos ligas) y a otro deporte; los adultos, a veces.
  const byName = (name: string) => config.disciplines.find((d) => d.name === name)!;
  const positions: Record<string, string[]> = {
    'Fútbol': ['Arco', 'Defensa', 'Mediocampo', 'Ataque'],
    'Básquet': ['Base', 'Escolta', 'Alero', 'Pívot'],
    'Vóley': ['Armado', 'Centro', 'Punta', 'Líbero'],
    Hockey: ['Arco', 'Defensa', 'Mediocampo', 'Ataque'],
  };
  const enrollments: { id: string; organizationId: string; personId: string; disciplineId: string; leagueId: string; startedOn: Date; createdByUserId: string; position?: string }[] = [];
  const enroll = (personId: string, discipline: (typeof config.disciplines)[number], league: (typeof discipline.leagues)[number]) =>
    enrollments.push({
      id: id(), organizationId, personId, disciplineId: discipline.id, leagueId: league.id,
      startedOn: day(thisYear, 3, 1), createdByUserId: actorUserId,
      ...(positions[discipline.name] ? { position: positions[discipline.name]![enrollments.length % 4] } : {}),
    });
  const yearOf = (d: Date) => d.getUTCFullYear();
  for (const person of people) {
    const age = thisYear - yearOf(person.birthDate);
    const kid = age < 17;
    const roll = rng.next();
    // Los dos hijos del grupo fijo juegan al fútbol.
    const fixed = person.accountId === accounts[0]!.id;
    if (kid) {
      if (fixed || roll < 0.62) {
        const football = byName('Fútbol');
        enroll(person.id, football, football.leagues[rng.next() < 0.5 ? 0 : 1]!);
      }
      if (rng.next() < 0.22) {
        const other = byName(rng.pick(['Básquet', 'Vóley', 'Hockey', 'Natación']));
        enroll(person.id, other, other.leagues[0]!);
      }
      if (rng.next() < 0.04) enroll(person.id, byName('Taller de ajedrez'), byName('Taller de ajedrez').leagues[0]!);
    } else if (roll < 0.3) {
      const other = byName(rng.pick(['Vóley', 'Hockey', 'Natación', 'Básquet']));
      enroll(person.id, other, other.leagues[0]!);
    }
  }
  await run(async (tx) => {
    for (let i = 0; i < enrollments.length; i += 2000) await tx.enrollment.createMany({ data: enrollments.slice(i, i + 2000) });
    // Becas: ~2 % de los socios, la mitad totales y la mitad parciales.
    const becados = people.filter(() => rng.next() < 0.02);
    await tx.scholarship.createMany({
      data: becados.map((p) => {
        const total = rng.next() < 0.5;
        return {
          organizationId, personId: p.id, disciplineId: rng.next() < 0.5 ? byName('Fútbol').id : null, valueType: 'PERCENT' as const,
          percentBp: total ? 10000 : rng.pick([2500, 5000, 7500]), validFrom: day(thisYear, 1, 1),
          reason: total ? 'Beca total del club' : 'Beca parcial por situación familiar', createdByUserId: actorUserId,
        };
      }),
    });
  });

  // 4. Emisión de los últimos meses (por la emisión real) y pagos del padrón.
  const periods: { year: number; month: number }[] = [];
  for (let back = monthsBack - 1; back >= 0; back -= 1) {
    const d = day(thisYear, thisMonth - back, 1);
    periods.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });
  }
  const issueMs: number[] = [];
  let charges = 0;
  for (const period of periods) {
    const started = Date.now();
    await run(async (tx) => {
      const created = await createBillingPeriod(tx, organizationId, { ...period, dueDate: day(period.year, period.month, 10) });
      const result = await issueDisciplineFees(tx, organizationId, created.id, null, actorUserId);
      charges += result.createdCount;
    });
    issueMs.push(Date.now() - started);
  }

  // Pagos mes a mes, cada uno en un día distinto: ~74 % de las cuentas está al día; ~9 % pagó la mitad del último
  // mes que paga y el resto dejó de pagar hace uno a cuatro meses, y unos pocos hace más (~500 de 1.800 socios quedan en deuda).
  const debtors: string[] = [];
  const todayAt = new Date(`${today}T15:00:00.000Z`);
  await run(async (tx) => {
    const owed = await tx.$queryRaw<{ account_id: string; due: Date; total: bigint }[]>`
      SELECT c.account_id, c.due_date AS due, sum(c.amount_cents - COALESCE((SELECT sum(a.amount_cents) FROM charge_adjustments a WHERE a.charge_id = c.id), 0))::bigint AS total
      FROM charges c WHERE c.organization_id = ${organizationId}::uuid GROUP BY c.account_id, c.due_date ORDER BY c.account_id, c.due_date`;
    const byAccount = new Map<string, bigint[]>();
    for (const row of owed) {
      const list = byAccount.get(row.account_id) ?? periods.map(() => 0n);
      list[periods.findIndex((p) => p.month === row.due.getUTCMonth() + 1 && p.year === row.due.getUTCFullYear())] = row.total;
      byAccount.set(row.account_id, list);
    }
    // Una categoría viene bastante peor que el resto, para que el inicio tenga algo que señalar.
    const behind = new Set((await tx.$queryRaw<{ account_id: string }[]>`
      SELECT DISTINCT p.account_id FROM people p
      JOIN enrollments e ON e.person_id = p.id JOIN disciplines d ON d.id = e.discipline_id
      WHERE p.organization_id = ${organizationId}::uuid AND d.name = 'Fútbol' AND EXTRACT(YEAR FROM p.birth_date) = 2013`).map((r) => r.account_id));
    const payments = [...byAccount].flatMap(([accountId, amounts]) => {
      const roll = behind.has(accountId) ? 0.81 + rng.next() * 0.19 : rng.next();
      let unpaid = accountId === accounts[0]!.id ? 2 : roll < 0.74 ? 0 : roll < 0.83 ? 1 : rng.int(1, 4);
      if (unpaid === 4 && rng.next() < 0.5) unpaid = rng.int(5, 8);
      unpaid = Math.min(unpaid, periods.length);
      if (unpaid > 0 && amounts.slice(-unpaid).some((v) => v > 0n)) debtors.push(accountId);
      return amounts.flatMap((total, i) => {
        const left = amounts.length - i;
        const amount = left > unpaid ? total : left === unpaid && roll >= 0.74 && roll < 0.83 ? total / 2n : 0n;
        if (amount <= 0n) return [];
        const when = new Date(day(periods[i]!.year, periods[i]!.month, rng.int(1, 22)).getTime() + rng.int(12, 23) * 3600_000);
        return [{
          id: id(), organizationId, accountId, amountCents: amount, method: rng.next() < 0.5 ? ('CASH' as const) : ('TRANSFER' as const),
          paidAt: when > todayAt ? todayAt : when, recordedByUserId: actorUserId,
        }];
      });
    });
    for (let i = 0; i < payments.length; i += 2000) await tx.payment.createMany({ data: payments.slice(i, i + 2000) });
    const accountIds = [...new Set(payments.map((p) => p.accountId))];
    for (let i = 0; i < accountIds.length; i += 500) await allocateOpenBalances(tx, organizationId, accountIds.slice(i, i + 500));
  });

  // 5. Cobranza en marcha: avisos de los últimos días, promesas (algunas ya vencidas) y transferencias sin identificar.
  await run(async (tx) => {
    const ago = (days: number) => new Date(todayAt.getTime() - days * 86_400_000);
    const noticed = debtors.filter((_, i) => i % 4 === 0);
    await tx.collectionNotice.createMany({
      data: noticed.map((accountId) => ({ organizationId, accountId, channel: 'WHATSAPP' as const, createdByUserId: actorUserId, createdAt: ago(rng.int(1, 9)) })),
    });
    await tx.paymentPromise.createMany({
      data: noticed.filter((_, i) => i % 5 === 0).map((accountId, i) => ({
        organizationId, accountId, amountCents: 1_500_000n, createdByUserId: actorUserId, createdAt: ago(8),
        promisedOn: day(thisYear, thisMonth, Number(today.slice(8, 10)) + (i % 2 === 0 ? -2 : 4)),
      })),
    });
    // Igual que al cargarlas en la app: quedan en la cola para sugerir de quién es cada una.
    await addTransfers(tx, organizationId, [['TRANSF DE GOMEZ LUIS', 1_900_000n], ['TRANSFERENCIA CTA PROPIA 0021', 1_400_000n], ['ACREDITACION R BENITEZ', 2_200_000n]].map(([description, amountCents], i) => ({
        externalReference: `gran-sur-${i + 1}`, description: description as string, amountCents: amountCents as bigint, occurredOn: day(thisYear, thisMonth, Math.max(Number(today.slice(8, 10)) - i, 1)),
    })));
  });

  // El seed deja las tablas sin estadísticas: sin esto, la primera consulta de deudores de la demo puede tardar minutos.
  if (options.analyze !== false) await run((tx) => analyzeAfterBulk(tx, Number.MAX_SAFE_INTEGER));

  return {
    skipped: false, members: people.length, accounts: accounts.length, enrollments: enrollments.length, charges,
    periods: periods.map((p) => `${p.year}-${String(p.month).padStart(2, '0')}`), issueMs,
  };
}
