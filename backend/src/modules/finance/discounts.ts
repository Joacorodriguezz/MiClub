/**
 * Descuentos de la emisión: multidisciplina, precio hermano y becas. Funciones puras.
 *
 * Reglas (doc 02, "Descuentos, precio hermano y becas"):
 * - Nunca cambian el precio base: cada descuento se asienta como ajuste del cargo.
 * - Cada descuento es porcentaje o monto fijo.
 * - Por defecto NO se acumulan: sobre cada cargo se aplica solo el mayor. Si el club elige
 *   acumular, se suman, y el total se topa en el precio base: un cargo nunca queda negativo.
 *
 * REDONDEO (regla escrita): un porcentaje se calcula en enteros, sobre el precio base del cargo
 * en centavos, y se redondea al centavo con las mitades hacia arriba:
 *
 *     descuento = floor((base × puntosBásicos + 5000) / 10000)
 *
 * Un monto fijo se aplica entero y se topa en el precio base. Nunca hay float.
 */

export type DiscountValue =
  | { valueType: 'PERCENT'; percentBp: number }
  | { valueType: 'FIXED'; fixedCents: bigint };

export type DiscountKind = 'MULTI_DISCIPLINE' | 'SIBLING' | 'SCHOLARSHIP';

/** Una cuota de la emisión: la social (sin disciplina) o la de una inscripción. */
export interface BillLine {
  /** Clave única de la cuota dentro del período (`e:<inscripción>` o `s:<socio>`). */
  key: string;
  accountId: string;
  personId: string;
  /** Null en la cuota social. */
  disciplineId: string | null;
  enrollmentId: string | null;
  baseCents: bigint;
  /** Para desempatar de forma fija (`YYYY-MM-DD`): nacimiento del socio e inicio de esta inscripción. Null si no se sabe. */
  birthDate?: string | null;
  startedOn?: string | null;
}

export type MultiDisciplineRule = DiscountValue & { id: string; kind: 'MULTI_DISCIPLINE' };
export type SiblingRule = DiscountValue & { id: string; kind: 'SIBLING'; scope: 'FAMILY' | 'SAME_DISCIPLINE' };
export type ScholarshipGrant = DiscountValue & {
  id: string;
  personId: string;
  /** Null = todos los cargos del socio, incluida la cuota social. */
  disciplineId: string | null;
  reason: string;
};

export interface AppliedDiscount {
  kind: DiscountKind;
  ruleId: string | null;
  scholarshipId: string | null;
  cents: bigint;
  reason: string;
}

/** Porcentaje en puntos básicos sobre un monto, redondeado al centavo (mitades hacia arriba). */
export function percentOf(baseCents: bigint, percentBp: number): bigint {
  if (baseCents <= 0n || percentBp <= 0) return 0n;
  return (baseCents * BigInt(percentBp) + 5000n) / 10000n;
}

/** Descuento de una regla sobre un cargo, topado en el precio base. */
export function discountOf(baseCents: bigint, value: DiscountValue): bigint {
  const raw = value.valueType === 'PERCENT' ? percentOf(baseCents, value.percentBp) : value.fixedCents;
  if (raw <= 0n) return 0n;
  return raw > baseCents ? baseCents : raw;
}

/** `1000` → `10`, `1250` → `12,5`. */
export function formatPercent(percentBp: number): string {
  const whole = Math.floor(percentBp / 100);
  const rest = percentBp % 100;
  return rest === 0 ? String(whole) : `${whole},${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/** `150000n` → `$ 1.500,00`. */
export function formatPesos(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `$ ${whole},${String(abs % 100n).padStart(2, '0')}`;
}

const describe = (value: DiscountValue) =>
  value.valueType === 'PERCENT' ? `${formatPercent(value.percentBp)} %` : formatPesos(value.fixedCents);

/** Prioridad al desempatar dos descuentos del mismo monto (y orden al acumular). */
const PRIORITY: Record<DiscountKind, number> = { SCHOLARSHIP: 0, SIBLING: 1, MULTI_DISCIPLINE: 2 };

interface Candidate extends AppliedDiscount {
  /** Para desempatar de forma estable. */
  tiebreak: string;
}

export interface DiscountInput {
  /** Todas las cuotas del período del club, ya emitidas o por emitir: de eso depende quién es "hermano" o "segunda disciplina". */
  lines: readonly BillLine[];
  multiDiscipline?: MultiDisciplineRule | null;
  sibling?: SiblingRule | null;
  scholarships?: readonly ScholarshipGrant[];
  /** Si los descuentos se suman. Por defecto, no: se aplica el mayor. */
  stack: boolean;
}

/** Fecha ausente al final: quien no tiene dato no gana el desempate. */
const compareDate = (a: string | null | undefined, b: string | null | undefined) =>
  a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1;

/** Con la misma cuota paga completa la inscripción más antigua (regla escrita, nunca por id). La clave solo cierra el desempate. */
const byBaseDesc = (a: BillLine, b: BillLine) =>
  a.baseCents === b.baseCents
    ? compareDate(a.startedOn, b.startedOn) || a.key.localeCompare(b.key)
    : a.baseCents > b.baseCents ? -1 : 1;

/**
 * Calcula los descuentos de cada cuota. Devuelve solo las cuotas con algún descuento.
 *
 * - Multidisciplina: un socio con dos o más cuotas de disciplina en el período paga completa
 *   la más cara; las demás reciben el descuento.
 * - Hermano: entre los socios de una cuenta con cuota de disciplina, paga completo el de mayor
 *   cuota (a igual cuota, el mayor; a igual fecha de nacimiento, el que se inscribió primero); los demás reciben el descuento sobre cada una de sus cuotas de disciplina. Con
 *   alcance `SAME_DISCIPLINE` el grupo es cuenta + disciplina: solo cuentan los hermanos que
 *   practican la misma.
 * - Beca: sobre las cuotas del socio (todas o las de una disciplina).
 * La cuota social no recibe multidisciplina ni hermano.
 */
export function computeDiscounts(input: DiscountInput): Map<string, AppliedDiscount[]> {
  const candidates = new Map<string, Candidate[]>();
  const add = (line: BillLine, c: Omit<Candidate, 'tiebreak'>, tiebreak: string) => {
    if (c.cents <= 0n) return;
    const list = candidates.get(line.key) ?? [];
    list.push({ ...c, tiebreak });
    candidates.set(line.key, list);
  };

  const disciplineLines = input.lines.filter((l) => l.enrollmentId !== null && l.baseCents > 0n);

  const md = input.multiDiscipline;
  if (md) {
    const byPerson = new Map<string, BillLine[]>();
    for (const line of disciplineLines) byPerson.set(line.personId, [...(byPerson.get(line.personId) ?? []), line]);
    for (const own of byPerson.values()) {
      if (own.length < 2) continue;
      for (const line of own.sort(byBaseDesc).slice(1)) {
        add(line, {
          kind: 'MULTI_DISCIPLINE', ruleId: md.id, scholarshipId: null, cents: discountOf(line.baseCents, md),
          reason: `Descuento por más de una disciplina (${describe(md)})`,
        }, md.id);
      }
    }
  }

  const sib = input.sibling;
  if (sib) {
    const groups = new Map<string, BillLine[]>();
    for (const line of disciplineLines) {
      const key = sib.scope === 'FAMILY' ? line.accountId : `${line.accountId}|${line.disciplineId}`;
      groups.set(key, [...(groups.get(key) ?? []), line]);
    }
    const label = sib.scope === 'FAMILY' ? 'familia' : 'misma disciplina';
    for (const group of groups.values()) {
      const perPerson = new Map<string, BillLine[]>();
      for (const line of group) perPerson.set(line.personId, [...(perPerson.get(line.personId) ?? []), line]);
      if (perPerson.size < 2) continue;
      const total = (lines: BillLine[]) => lines.reduce((acc, l) => acc + l.baseCents, 0n);
      const ranked = [...perPerson.entries()].sort(([idA, a], [idB, b]) => {
        const diff = total(b) - total(a);
        if (diff !== 0n) return diff > 0n ? 1 : -1;
        // Misma cuota total: paga completo el mayor (nace antes); si nacieron el mismo día, el que se inscribió primero.
        const born = (ls: BillLine[]) => ls.map((l) => l.birthDate).find((v) => v) ?? null;
        const first = (ls: BillLine[]) => ls.map((l) => l.startedOn).filter((v): v is string => Boolean(v)).sort()[0] ?? null;
        return compareDate(born(a), born(b)) || compareDate(first(a), first(b)) || idA.localeCompare(idB);
      });
      for (const [, lines] of ranked.slice(1)) {
        for (const line of lines) {
          add(line, {
            kind: 'SIBLING', ruleId: sib.id, scholarshipId: null, cents: discountOf(line.baseCents, sib),
            reason: `Precio hermano, ${label} (${describe(sib)})`,
          }, sib.id);
        }
      }
    }
  }

  for (const grant of input.scholarships ?? []) {
    for (const line of input.lines) {
      if (line.personId !== grant.personId || line.baseCents <= 0n) continue;
      if (grant.disciplineId !== null && grant.disciplineId !== line.disciplineId) continue;
      const total = grant.valueType === 'PERCENT' && grant.percentBp === 10000;
      add(line, {
        kind: 'SCHOLARSHIP', ruleId: null, scholarshipId: grant.id, cents: discountOf(line.baseCents, grant),
        reason: `${total ? 'Beca total' : `Beca parcial (${describe(grant)})`}: ${grant.reason}`,
      }, grant.id);
    }
  }

  const base = new Map(input.lines.map((l) => [l.key, l.baseCents]));
  const result = new Map<string, AppliedDiscount[]>();
  for (const [key, list] of candidates) {
    const ordered = [...list].sort((a, b) =>
      a.cents === b.cents
        ? PRIORITY[a.kind] - PRIORITY[b.kind] || a.tiebreak.localeCompare(b.tiebreak)
        : a.cents > b.cents ? -1 : 1);
    let chosen = ordered.slice(0, 1);
    if (input.stack) {
      // Se suman sobre el precio base y el total se topa en él: nunca queda negativo.
      let remaining = base.get(key) ?? 0n;
      chosen = [];
      for (const c of [...list].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.tiebreak.localeCompare(b.tiebreak))) {
        const cents = c.cents > remaining ? remaining : c.cents;
        if (cents <= 0n) continue;
        chosen.push({ ...c, cents });
        remaining -= cents;
      }
    }
    if (chosen.length > 0) {
      result.set(key, chosen.map((c) => ({
        kind: c.kind, ruleId: c.ruleId, scholarshipId: c.scholarshipId, cents: c.cents, reason: c.reason,
      })));
    }
  }
  return result;
}
