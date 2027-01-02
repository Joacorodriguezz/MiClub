import { useState } from 'react';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { plural, today } from '../../shared/utils/format';
import { byMinute, canEnter, numberOrNull, onField, VENUES, type LineupPlayer, type Match, type MatchRules, type MatchSummary, type Substitution } from './matches';

type Header = Omit<MatchSummary, 'id' | 'leagueId' | 'category'> & MatchRules;
type Save<T> = (value: T) => Promise<unknown>;

const NumberInput = ({ name, value, min, max }: { name: string; value: number | null; min: number; max: number }) =>
  <input name={name} type="number" inputMode="numeric" min={min} max={max} defaultValue={value ?? ''} autoComplete="off" />;

/** Cómo se juega: de la disciplina, o de un partido en particular. */
export function RulesFields({ rules }: { rules: MatchRules }) {
  return (
    <>
      <Field label="Duración en minutos" hint="Sumando todos los tiempos. Vacío si no se juega por tiempo, como el vóley."><NumberInput name="minutes" value={rules.minutes} min={1} max={300} /></Field>
      <Field label="Cuántos titulares" hint="Vacío: sin límite."><NumberInput name="starters" value={rules.starters} min={1} max={30} /></Field>
      <Field label="Cambios permitidos" hint="Vacío: sin límite."><NumberInput name="maxSubstitutions" value={rules.maxSubstitutions} min={0} max={100} /></Field>
      <label className="choice"><input type="checkbox" name="reentry" defaultChecked={rules.reentry} /><span>Quien sale puede volver a entrar</span></label>
    </>
  );
}

export const readRules = (form: FormData): MatchRules => ({
  minutes: numberOrNull(form.get('minutes')), starters: numberOrNull(form.get('starters')),
  maxSubstitutions: numberOrNull(form.get('maxSubstitutions')), reentry: form.get('reentry') === 'on',
});

export function MatchForm({ match, rules, label, save }: { match?: Match; rules: MatchRules; label: string; save: Save<Header> }) {
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(() => save({
        ...readRules(form), playedOn: String(form.get('playedOn')), opponent: String(form.get('opponent')).trim(), venue: form.get('venue') as Header['venue'],
        ownScore: numberOrNull(form.get('ownScore')), opponentScore: numberOrNull(form.get('opponentScore')),
      }));
    }}>
      <Field label="Rival"><input name="opponent" required maxLength={80} defaultValue={match?.opponent} autoComplete="off" /></Field>
      <Field label="Fecha del partido"><input name="playedOn" type="date" required defaultValue={match?.playedOn ?? today()} /></Field>
      <fieldset>
        <legend>Dónde se juega</legend>
        <div className="segments">
          {VENUES.map((v) => <label key={v.value}><input type="radio" name="venue" value={v.value} defaultChecked={v.value === (match?.venue ?? 'HOME')} />{v.label}</label>)}
        </div>
      </fieldset>
      <div className="grid">
        <Field label="Resultado nuestro"><NumberInput name="ownScore" value={match?.ownScore ?? null} min={0} max={999} /></Field>
        <Field label="Resultado del rival"><NumberInput name="opponentScore" value={match?.opponentScore ?? null} min={0} max={999} /></Field>
      </div>
      <details className="more"><summary>Duración y cambios</summary><RulesFields rules={match ?? rules} /></details>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{label}</button></div>
    </form>
  );
}

type Role = 'starter' | 'bench' | 'out';
const ROLES: { value: Role; label: string }[] = [{ value: 'starter', label: 'Titular' }, { value: 'bench', label: 'Suplente' }, { value: 'out', label: 'No va' }];

/** La lista entera en una pantalla: un toque por jugador, para armarla en la cancha. */
export function LineupForm({ match, save }: { match: Match; save: Save<LineupPlayer[]> }) {
  const { run, busy, error } = useAction();
  const [roles, setRoles] = useState<Record<string, Role>>(() => Object.fromEntries(match.players.map((p) => [p.personId, p.starter ? 'starter' : 'bench'])));
  const known = new Map(match.players.map((p) => [p.personId, p]));
  // Quien ya está en el partido se muestra aunque hoy no sea del plantel.
  const people = [
    ...match.candidates.map((c) => ({ id: c.id, firstName: c.firstName, lastName: c.lastName, category: c.category })),
    ...match.players.filter((p) => !match.candidates.some((c) => c.id === p.personId)).map((p) => ({ id: p.personId, firstName: p.firstName, lastName: p.lastName, category: match.category })),
  ];
  const own = people.filter((p) => (p.category ?? '').toLowerCase() === (match.category ?? '').toLowerCase() || known.has(p.id));
  const others = people.filter((p) => !own.includes(p));
  const starters = Object.values(roles).filter((r) => r === 'starter').length;
  const row = (p: typeof people[number]) => (
    <fieldset key={p.id} className="lineup-row">
      <legend>{p.lastName}, {p.firstName}</legend>
      <div className="segments">
        {ROLES.map((r) => (
          <label key={r.value}><input type="radio" name={p.id} checked={(roles[p.id] ?? 'out') === r.value} onChange={() => setRoles((all) => ({ ...all, [p.id]: r.value }))} />{r.label}</label>
        ))}
      </div>
    </fieldset>
  );
  if (people.length === 0) return <p>Todavía no hay jugadores anotados en esta categoría.</p>;
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void run(() => save(people.filter((p) => (roles[p.id] ?? 'out') !== 'out').map((p) => ({
        personId: p.id, firstName: p.firstName, lastName: p.lastName, starter: roles[p.id] === 'starter', manualMinutes: known.get(p.id)?.manualMinutes ?? null, played: false, playedMinutes: null,
      }))));
    }}>
      <p role="status">{plural(starters, 'titular', 'titulares')}{match.starters !== null && ` de ${match.starters}`}</p>
      {own.map(row)}
      {others.length > 0 && <details className="more"><summary>Sumar de otra categoría</summary>{others.map(row)}</details>}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar lista</button></div>
    </form>
  );
}

export function SubstitutionForm({ match, save }: { match: Match; save: Save<Substitution[]> }) {
  const { run, busy, error } = useAction();
  const field = onField(match);
  const enter = new Set(canEnter(match));
  const options = (ids: Set<string>) => match.players.filter((p) => ids.has(p.personId)).map((p) => <option key={p.personId} value={p.personId}>{p.lastName}, {p.firstName}</option>);
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(() => save(byMinute([...match.substitutions, { minute: numberOrNull(form.get('minute')), outPersonId: String(form.get('out')), inPersonId: String(form.get('in')) }])));
    }}>
      {match.minutes !== null && <Field label="Minuto" hint="Contando desde el comienzo del partido."><input name="minute" type="number" inputMode="numeric" required min={0} max={match.minutes} autoComplete="off" /></Field>}
      <Field label="Sale"><select name="out" required defaultValue=""><option value="" disabled>Elegí quién</option>{options(field)}</select></Field>
      <Field label="Entra"><select name="in" required defaultValue=""><option value="" disabled>Elegí quién</option>{options(enter)}</select></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar cambio</button></div>
    </form>
  );
}

export function MinutesForm({ player, max, save }: { player: LineupPlayer; max: number; save: Save<number | null> }) {
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void run(() => save(numberOrNull(new FormData(event.currentTarget).get('minutes'))));
    }}>
      <Field label="Minutos que jugó" hint="Vacío: se calculan con los cambios.">
        <input name="minutes" type="number" inputMode="numeric" min={0} max={max} defaultValue={player.manualMinutes ?? ''} placeholder={String(player.playedMinutes ?? '')} autoComplete="off" />
      </Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>Guardar minutos</button></div>
    </form>
  );
}
