/**
 * Formación de un partido: quiénes jugaron y cuántos minutos. Funciones puras, sin base. Los minutos se calculan con los
 * cambios cada vez que se leen, así corregir un cambio corrige los minutos.
 */

/** Cómo se juega. `minutes` null: no va por tiempo (vóley), así que no hay minutos que contar. */
export interface MatchRules {
  minutes: number | null;
  starters: number | null;
  /** null: sin límite. */
  maxSubstitutions: number | null;
  /** Quien salió puede volver a entrar (básquet, handball, futsal). */
  reentry: boolean;
}
export interface LineupPlayer { personId: string; starter: boolean; manualMinutes: number | null }
export interface Substitution { minute: number | null; outPersonId: string; inPersonId: string }
export interface Lineup { players: LineupPlayer[]; substitutions: Substitution[] }

export interface Played { personId: string; played: boolean; /** null: el partido no va por tiempo. */ minutes: number | null }

/** Los cambios en el orden en que pasaron. En el mismo minuto vale el orden de carga. */
export const inOrder = (substitutions: readonly Substitution[]): Substitution[] =>
  [...substitutions].sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0));

/** Primer problema de la formación, en castellano, o null. `name` pone el nombre del jugador en el mensaje. */
export function lineupProblem(rules: MatchRules, lineup: Lineup, name: (personId: string) => string): string | null {
  const called = new Set(lineup.players.map((p) => p.personId));
  if (called.size !== lineup.players.length) return 'Hay un jugador repetido';
  const field = new Set(lineup.players.filter((p) => p.starter).map((p) => p.personId));
  if (rules.starters !== null && field.size > rules.starters) return `Son ${rules.starters} titulares como máximo y hay ${field.size}`;
  if (rules.maxSubstitutions !== null && lineup.substitutions.length > rules.maxSubstitutions) {
    if (rules.maxSubstitutions === 0) return 'En este partido no se permiten cambios';
    return rules.maxSubstitutions === 1 ? 'Se permite un solo cambio' : `Se permiten ${rules.maxSubstitutions} cambios como máximo`;
  }
  if (rules.minutes !== null && lineup.players.some((p) => p.manualMinutes !== null && p.manualMinutes > rules.minutes!)) {
    return `Nadie puede jugar más de ${rules.minutes} minutos`;
  }
  const left = new Set<string>();
  for (const s of inOrder(lineup.substitutions)) {
    if (rules.minutes !== null && s.minute === null) return 'Falta el minuto de un cambio';
    if (rules.minutes !== null && s.minute! > rules.minutes) return `El partido dura ${rules.minutes} minutos y hay un cambio en el ${s.minute}`;
    const when = s.minute === null ? '' : ` en el minuto ${s.minute}`;
    if (!called.has(s.outPersonId) || !called.has(s.inPersonId)) return 'Hay un cambio con alguien que no está en la lista del partido';
    if (!field.has(s.outPersonId)) return `${name(s.outPersonId)} no estaba en la cancha${when}`;
    if (field.has(s.inPersonId)) return `${name(s.inPersonId)} ya estaba en la cancha${when}`;
    if (!rules.reentry && left.has(s.inPersonId)) return `${name(s.inPersonId)} ya había salido y no puede volver a entrar`;
    field.delete(s.outPersonId);
    left.add(s.outPersonId);
    field.add(s.inPersonId);
  }
  return null;
}

/** Cuánto jugó cada uno. La corrección a mano gana sobre el cálculo. */
export function playedTime(rules: Pick<MatchRules, 'minutes'>, lineup: Lineup): Played[] {
  const since = new Map(lineup.players.filter((p) => p.starter).map((p) => [p.personId, 0]));
  const total = new Map<string, number>();
  const entered = new Set(since.keys());
  const close = (personId: string, minute: number) => {
    const from = since.get(personId);
    if (from === undefined) return;
    total.set(personId, (total.get(personId) ?? 0) + Math.max(minute - from, 0));
    since.delete(personId);
  };
  for (const s of inOrder(lineup.substitutions)) {
    close(s.outPersonId, s.minute ?? 0);
    since.set(s.inPersonId, s.minute ?? 0);
    entered.add(s.inPersonId);
  }
  if (rules.minutes !== null) for (const personId of [...since.keys()]) close(personId, rules.minutes);
  return lineup.players.map(({ personId, manualMinutes }) => ({
    personId,
    played: manualMinutes === null ? entered.has(personId) : manualMinutes > 0,
    minutes: rules.minutes === null ? null : manualMinutes ?? total.get(personId) ?? 0,
  }));
}
