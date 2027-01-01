import { billsInMonth, isEnrolledIn, monthBounds } from './billing-months';
import { chargeForJoin, type JoinProration, type ProrationDetail } from './proration';

/**
 * Qué cuotas le faltan a un período, según el padrón, las inscripciones, los precios y lo ya emitido. Funciones puras
 * (fechas `YYYY-MM-DD`): las usan la emisión y su resumen, y la consulta de meses incompletos, que las corre para
 * varios meses con los datos cargados una sola vez. Así las dos dicen siempre lo mismo.
 */
export interface FeeMonth { year: number; month: number }
export interface FeePerson {
  id: string; accountId: string; accountName: string; firstName: string; lastName: string;
  categoryId: string; categoryName: string; joinedOn: string;
  /** Cuándo se cargó; solo importa para el precio congelado. */
  createdAt?: Date;
}
export interface FeeEnrollment {
  id: string; personId: string; disciplineId: string; disciplineName: string; startedOn: string; endedOn: string | null;
}
export interface IssuedFee {
  accountId: string; personId: string | null; enrollmentId: string | null; disciplineId: string | null;
  /** Los socios que cubre una cuota por cuenta. */
  memberIds?: readonly string[];
}

/**
 * La cuota salió por socio (club con disciplinas). Quien se suma a una cuenta ya emitida recibe una cuota aparte, a su
 * nombre, pero sigue siendo de la emisión por cuenta: se distingue porque dice a quién cubre.
 */
export const isPersonFee = (c: { personId: string | null; memberIds?: readonly string[] }) =>
  c.personId !== null && (c.memberIds ?? []).length === 0;

/** Quienes ya entraron en una cuota por cuenta ese mes, estén hoy en la cuenta que estén. */
const coveredBy = (issued: readonly { memberIds?: readonly string[] }[]) => new Set(issued.flatMap((c) => c.memberIds ?? []));
export interface FeePrice { disciplineId: string | null; categoryId: string; cents: bigint; months: number[] | null }

/** Cambia el precio que le toca a alguien (precio congelado: la lista de cuando adelantó). */
export type PriceFor = (person: FeePerson, disciplineId: string | null, current: FeePrice | undefined) => FeePrice | undefined;
const listPrice: PriceFor = (_person, _disciplineId, current) => current;

export const feeKey = (c: { personId: string | null; enrollmentId: string | null }) =>
  c.enrollmentId ? `e:${c.enrollmentId}` : `s:${c.personId}`;

export interface FreshDisciplineFee {
  key: string;
  person: FeePerson;
  disciplineId: string | null;
  disciplineName: string | null;
  enrollmentId: string | null;
  cents: bigint;
  proration: ProrationDetail | null;
}

/** A quién no se le puede calcular la cuota porque falta un precio. */
export interface Unpriced { accountId: string; personId: string; personName: string; label: string }
const unpricedOf = (p: FeePerson, label: string): Unpriced =>
  ({ accountId: p.accountId, personId: p.id, personName: `${p.lastName}, ${p.firstName}`, label });

/** Cuotas por socio e inscripción. `people` son los socios activos; los que ingresaron después de ese mes no cuentan. */
export function freshDisciplineFees({ period, people, enrollments, prices, issued, rule, priceFor = listPrice }: {
  period: FeeMonth; people: readonly FeePerson[]; enrollments: readonly FeeEnrollment[]; prices: readonly FeePrice[];
  issued: readonly IssuedFee[]; rule: JoinProration; priceFor?: PriceFor;
}) {
  const { last } = monthBounds(period.year, period.month);
  // Una cuenta que ya tiene su cuota emitida por cuenta (antes de cargar disciplinas) está cobrada: no se le suma otra.
  const billedByAccount = new Set(issued.filter((c) => c.personId === null).map((c) => c.accountId));
  const issuedKeys = new Set(issued.filter((c) => c.personId !== null).map(feeKey));
  const covered = coveredBy(issued);
  const priceOf = new Map(prices.map((p) => [`${p.disciplineId ?? ''}|${p.categoryId}`, p]));

  const missing = new Set<string>();
  const unpriced: Unpriced[] = [];
  let exemptCount = 0;
  let deferredCount = 0;
  const fees: FreshDisciplineFee[] = [];
  const consider = (
    person: FeePerson, key: string, price: FeePrice | undefined, missingLabel: string,
    describe: Pick<FreshDisciplineFee, 'disciplineId' | 'disciplineName' | 'enrollmentId'>, startedOn: string,
  ) => {
    if (issuedKeys.has(key) || billedByAccount.has(person.accountId) || covered.has(person.id)) return;
    if (!price) {
      missing.add(missingLabel);
      unpriced.push(unpricedOf(person, missingLabel));
      return;
    }
    if (!billsInMonth(price.months, period.month)) return;
    const join = chargeForJoin(rule, price.cents, startedOn, period.year, period.month);
    if (join.deferred) {
      // Una disciplina o un tipo de socio gratuito sigue siendo exento, no «desde el mes siguiente».
      if (price.cents === 0n) exemptCount += 1;
      else deferredCount += 1;
      return;
    }
    if (join.cents === 0n) {
      exemptCount += 1;
      return;
    }
    fees.push({ key, person, ...describe, cents: join.cents, proration: join.proration });
  };

  const personById = new Map<string, FeePerson>();
  for (const person of people) {
    if (person.joinedOn > last) continue;
    personById.set(person.id, person);
    consider(person, `s:${person.id}`, priceFor(person, null, priceOf.get(`|${person.categoryId}`)), person.categoryName, {
      disciplineId: null, disciplineName: null, enrollmentId: null,
    }, person.joinedOn);
  }
  // Una persona paga UNA cuota por disciplina y mes. Si se dio de baja y volvió a inscribirse en la misma
  // disciplina dentro del mes, hay dos inscripciones vigentes ese mes (el índice único es por inscripción):
  // se cobra una sola, la más reciente, y ninguna si el mes ya se emitió con la anterior.
  const billedPersonDiscipline = new Set(
    issued.filter((c) => c.enrollmentId && c.disciplineId).map((c) => `${c.personId}|${c.disciplineId}`),
  );
  const current = enrollments.filter((e) => isEnrolledIn(e, period.year, period.month));
  // Quien se dio de baja y volvió en el mismo mes no es un alta nueva: cuenta el inicio más viejo de ese mes.
  const firstStartOf = new Map<string, string>();
  for (const e of current) {
    const slot = `${e.personId}|${e.disciplineId}`;
    const first = firstStartOf.get(slot);
    if (!first || e.startedOn < first) firstStartOf.set(slot, e.startedOn);
  }
  const latestFirst = [...current].sort((x, y) =>
    x.startedOn === y.startedOn ? x.id.localeCompare(y.id) : x.startedOn < y.startedOn ? 1 : -1);
  for (const e of latestFirst) {
    const person = personById.get(e.personId);
    if (!person) continue;
    const slot = `${e.personId}|${e.disciplineId}`;
    if (billedPersonDiscipline.has(slot) && !issuedKeys.has(`e:${e.id}`)) continue;
    billedPersonDiscipline.add(slot);
    consider(person, `e:${e.id}`, priceFor(person, e.disciplineId, priceOf.get(`${e.disciplineId}|${person.categoryId}`)), `${e.disciplineName} · ${person.categoryName}`, {
      disciplineId: e.disciplineId, disciplineName: e.disciplineName, enrollmentId: e.id,
    }, firstStartOf.get(slot)!);
  }
  return {
    fees, exemptCount, deferredCount, unpriced, categoriesWithoutPrice: [...missing].sort(),
    alreadyIssuedCount: issuedKeys.size + billedByAccount.size,
  };
}

export interface FreshAccountFee {
  accountId: string;
  accountName: string;
  /** Solo en la cuota aparte de quien se sumó a una cuenta que ya tenía la del mes. */
  personId: string | null;
  cents: bigint;
  /** Socios que suman a la cuota, con su proporcional si lo hay. */
  members: { id: string; firstName: string; proration: ProrationDetail | null }[];
}

/**
 * Cuota por cuenta (clubes sin disciplinas): la suma del precio social de cada socio activo. Si la cuenta ya tiene la del
 * mes, cada socio que no está cubierto lleva una cuota aparte, a su nombre (la emitida es inmutable).
 */
export function freshAccountFees({ period, people, prices, issued, rule, priceFor = listPrice }: {
  period: FeeMonth; people: readonly FeePerson[]; prices: readonly FeePrice[];
  issued: readonly { accountId: string; personId: string | null; memberIds?: readonly string[] }[]; rule: JoinProration;
  priceFor?: PriceFor;
}) {
  const { last } = monthBounds(period.year, period.month);
  // Un precio con meses de cobro que no incluyen este período no genera cuota (no es un precio faltante).
  const priceOf = new Map(prices.filter((p) => p.disciplineId === null).map((p) => [p.categoryId, p]));
  const accountFees = issued.filter((c) => c.personId === null);
  const alreadyIssued = new Set(accountFees.map((c) => c.accountId));
  // Una cuota que no dice a quién cubre se toma como de toda la cuenta.
  const closed = new Set(accountFees.filter((c) => (c.memberIds ?? []).length === 0).map((c) => c.accountId));
  const covered = coveredBy(issued);
  const missing = new Set<string>();
  const unpriced: Unpriced[] = [];
  const byAccount = new Map<string, FreshAccountFee & { deferred: number }>();
  for (const p of people) {
    if (p.joinedOn > last || covered.has(p.id) || closed.has(p.accountId)) continue;
    const price = priceFor(p, null, priceOf.get(p.categoryId));
    const amount = price && (billsInMonth(price.months, period.month) ? price.cents : 0n);
    if (amount === undefined) {
      missing.add(p.categoryName);
      unpriced.push(unpricedOf(p, p.categoryName));
    }
    const personId = alreadyIssued.has(p.accountId) ? p.id : null;
    const key = personId ?? p.accountId;
    const entry = byAccount.get(key) ?? { accountId: p.accountId, accountName: p.accountName, personId, cents: 0n, members: [], deferred: 0 };
    if (amount) {
      const join = chargeForJoin(rule, amount, p.joinedOn, period.year, period.month);
      if (join.deferred) {
        entry.deferred += 1;
      } else if (join.cents > 0n) {
        entry.cents += join.cents;
        entry.members.push({ id: p.id, firstName: p.firstName, proration: join.proration });
      }
    }
    byAccount.set(key, entry);
  }
  const fees: FreshAccountFee[] = [];
  let exemptCount = 0;
  let deferredCount = 0;
  for (const { deferred, ...fee } of byAccount.values()) {
    if (fee.cents > 0n) fees.push(fee);
    // Los exentos y los que empiezan el mes siguiente ya se contaron al emitir la cuenta.
    if (fee.personId !== null) continue;
    deferredCount += deferred;
    if (fee.cents === 0n && deferred === 0) exemptCount += 1;
  }
  return { fees, exemptCount, deferredCount, unpriced, categoriesWithoutPrice: [...missing].sort(), alreadyIssuedCount: alreadyIssued.size };
}
