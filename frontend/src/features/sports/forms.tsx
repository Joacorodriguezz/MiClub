import { useState, type FormEvent } from 'react';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { parsePesos, plural, shortMonth, today } from '../../shared/utils/format';
import { useClub } from '../auth/AuthContext';
import { nextYears, type AgeCategory, type DisciplinePrice, type Season } from './sports';

type Saved = (text: string) => void;

/** Un solo dato con nombre: liga nueva o cambio de nombre. */
export function NameForm({ path, method, label, hint, name = '', saved }: { path: string; method: 'POST' | 'PATCH'; label: string; hint?: string; name?: string; saved: (name: string) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const next = String(new FormData(event.currentTarget).get('name')).trim();
      void run(async () => { await api(path, { method, body: { name: next } }); saved(next); });
    }}>
      <Field label="Nombre" hint={hint}><input name="name" required maxLength={80} defaultValue={name} autoComplete="off" /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{label}</button></div>
    </form>
  );
}

export function SeasonForm({ season, seasons, saved }: { season: Season | null; seasons: Season[]; saved: Saved }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const [year, setYear] = useState(() => season?.year ?? Math.max(Number(today().slice(0, 4)) - 1, ...seasons.map((s) => s.year)) + 1);
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const dates = { startsOn: form.get('startsOn'), endsOn: form.get('endsOn') };
      void run(async () => {
        if (season) await api(`/seasons/${season.id}`, { method: 'PATCH', body: dates });
        else await api('/seasons', { method: 'POST', body: { year, ...dates } });
        saved(season ? `Se cambiaron las fechas de la temporada ${season.year}.` : `Temporada ${year} creada. Ahora falta armar las categorías de cada liga.`);
      });
    }}>
      {!season && <Field label="Año"><input type="number" required min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} /></Field>}
      <div className="grid" key={year}>
        <Field label="Empieza"><input name="startsOn" type="date" required defaultValue={season?.startsOn ?? `${year}-03-01`} /></Field>
        <Field label="Termina"><input name="endsOn" type="date" required defaultValue={season?.endsOn ?? `${year}-12-31`} /></Field>
      </div>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{season ? 'Guardar fechas' : 'Crear temporada'}</button></div>
    </form>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const SCHOOL_YEAR = MONTHS.slice(2);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((m) => b.includes(m));

/** Un precio para uno o varios tipos de socio a la vez: en casi todos los clubes la disciplina cuesta lo mismo para todos. */
export function DisciplinePriceForm({ disciplineId, prices, only, saved }: { disciplineId: string; prices: DisciplinePrice[]; only: DisciplinePrice | null; saved: Saved }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  const [chosen, setChosen] = useState<string[]>(() => (only ? [only.categoryId] : prices.map((p) => p.categoryId)));
  const before = (only ?? prices.find((p) => p.currentMonths))?.currentMonths ?? MONTHS;
  const [months, setMonths] = useState<number[]>(before);
  const [picking, setPicking] = useState(!same(before, MONTHS) && !same(before, SCHOOL_YEAR));
  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountCents = parsePesos(String(form.get('amount')));
    if (amountCents === null) return setError('Escribí el importe así: 15.000 o 15000,50');
    if (chosen.length === 0) return setError('Elegí al menos un tipo de socio.');
    if (months.length === 0) return setError('Elegí al menos un mes.');
    void run(async () => {
      for (const categoryId of chosen) {
        await api(`/disciplines/${disciplineId}/prices`, { method: 'POST', body: { categoryId, amountCents, validFrom: form.get('validFrom'), months: months.length === 12 ? null : months } });
        // Si se corta en el medio, reintentar sigue por los que faltan.
        setChosen((list) => (list.length > 1 ? list.filter((id) => id !== categoryId) : list));
      }
      saved(only ? `Precio de ${only.categoryName} guardado.` : `Precio guardado para ${plural(chosen.length, 'tipo de socio', 'tipos de socio')}.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Precio por mes" hint="Poné 0 si no paga nada."><input name="amount" className="amount" required inputMode="decimal" autoComplete="off" /></Field>
      {!only && prices.length > 1 && (
        <fieldset>
          <legend>Quiénes pagan este precio</legend>
          {prices.map((p) => <label key={p.categoryId} className="choice"><input type="checkbox" checked={chosen.includes(p.categoryId)} onChange={() => setChosen(toggle(chosen, p.categoryId))} /><span>{p.categoryName}</span></label>)}
        </fieldset>
      )}
      <fieldset>
        <legend>Qué meses se cobra</legend>
        <div className="segments">
          <label><input type="radio" name="when" checked={!picking && same(months, MONTHS)} onChange={() => { setPicking(false); setMonths(MONTHS); }} />Todo el año</label>
          <label><input type="radio" name="when" checked={!picking && same(months, SCHOOL_YEAR)} onChange={() => { setPicking(false); setMonths(SCHOOL_YEAR); }} />Marzo a diciembre</label>
          <label><input type="radio" name="when" checked={picking} onChange={() => setPicking(true)} />Elegir meses</label>
        </div>
        {picking && (
          <div className="months" role="group" aria-label="Meses">
            {MONTHS.map((m) => <label key={m}><input type="checkbox" checked={months.includes(m)} onChange={() => setMonths(toggle(months, m))} />{shortMonth(m)}</label>)}
          </div>
        )}
      </fieldset>
      <Field label="Vigente desde" hint="Las cuotas ya emitidas no cambian."><input name="validFrom" type="date" required defaultValue={today()} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Guardando…' : 'Guardar precio'}</button></div>
    </form>
  );
}

/** Alta o cambio de una categoría por edad. Al agregar se queda abierto: se cargan varias de corrido. */
export function AgeCategoryForm({ leagueId, season, category, rows, saved }: { leagueId: string; season: Season; category: AgeCategory | null; rows: AgeCategory[]; saved: (stay: boolean) => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const years = category ?? nextYears(rows, season.year);
  return (
    <form className="form" key={category?.id ?? rows.length} onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const body = { name: form.get('name'), birthYearFrom: Number(form.get('from')), birthYearTo: Number(form.get('to')) };
      void run(async () => {
        if (category) await api(`/equivalences/${category.id}`, { method: 'PATCH', body });
        else await api(`/leagues/${leagueId}/equivalences`, { method: 'POST', body: { seasonId: season.id, ...body } });
        saved(!category);
      });
    }}>
      {!category && rows.length > 0 && <p role="status">Ya cargaste {rows.map((r) => r.name).join(', ')}.</p>}
      <Field label="Nombre" hint="Como la llama la liga: Octava, Sub 14, Mini."><input name="name" required maxLength={80} defaultValue={category?.name} autoComplete="off" /></Field>
      <div className="grid two">
        <Field label="Nacidos desde"><input name="from" type="number" inputMode="numeric" required min={1900} max={2100} defaultValue={years.birthYearFrom} /></Field>
        <Field label="Hasta"><input name="to" type="number" inputMode="numeric" required min={1900} max={2100} defaultValue={years.birthYearTo} /></Field>
      </div>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{category ? 'Guardar' : rows.length > 0 ? 'Agregar otra' : 'Agregar'}</button></div>
    </form>
  );
}
