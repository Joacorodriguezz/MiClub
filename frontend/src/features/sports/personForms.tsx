import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Field, Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { PersonDetail } from '../../shared/types/api';
import { today } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { DiscountFields } from './DiscountFields';
import { readDiscount, yearsText, type AgeTable, type Discipline, type DiscountValue, type Enrollment } from './sports';

/* Ventanas de la ficha: anotar en una disciplina, cambiar de categoría y dar una beca. */

interface FormProps { saved: (text: string) => void }
type Who = Pick<PersonDetail, 'id' | 'firstName'>;
const Actions = ({ busy, label }: { busy: boolean; label: string }) => <div className="dialog-actions"><button disabled={busy}>{label}</button></div>;

export function EnrollForm({ person, disciplines, taken, saved }: FormProps & { person: Who; disciplines: Discipline[]; taken: Enrollment[] }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const free = disciplines.filter((d) => !taken.some((e) => e.disciplineId === d.id && !e.endedOn));
  const [id, setId] = useState(free.length === 1 ? free[0]!.id : '');
  const discipline = free.find((d) => d.id === id);
  if (free.length === 0) return <p>{disciplines.length === 0 ? <>El club todavía no cargó disciplinas. <Link to="/disciplinas">Ir a Disciplinas</Link></> : `${person.firstName} ya está en todas las disciplinas del club.`}</p>;
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(async () => {
        await api(`/people/${person.id}/enrollments`, { method: 'POST', body: { disciplineId: id, leagueId: form.get('league'), startedOn: form.get('startedOn'), position: form.get('position') } });
        saved(`${person.firstName} quedó en ${discipline!.name}.`);
      });
    }}>
      <Field label="Disciplina">
        <select required value={id} onChange={(e) => setId(e.target.value)}><option value="">Elegir</option>{free.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
      </Field>
      {discipline && (discipline.leagues.length === 0 ? <Notice>{discipline.name} todavía no tiene liga. <Link to={`/disciplinas/${id}`}>Agregarla</Link></Notice> : (
        <Field label="Liga"><select key={id} name="league" required>{discipline.leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
      ))}
      <Field label="Desde" hint="Se le cobra desde ese mes. Los meses ya emitidos se completan en «Cuotas del mes»."><input name="startedOn" type="date" required defaultValue={today()} /></Field>
      {discipline && ['Fútbol', 'Básquet', 'Vóley', 'Hockey'].includes(discipline.name) && <Field label="Posición (opcional)"><input name="position" maxLength={80} /></Field>}
      <Notice>{error}</Notice>
      <Actions busy={busy || !discipline || discipline.leagues.length === 0} label="Anotar" />
    </form>
  );
}

export function PositionForm({ enrollment: e, saved }: FormProps & { enrollment: Enrollment }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  return <form className="form" onSubmit={(event) => {
    event.preventDefault();
    const position = String(new FormData(event.currentTarget).get('position') ?? '').trim();
    void run(async () => { await api(`/enrollments/${e.id}/position`, { method: 'PATCH', body: { position } }); saved('Posición guardada.'); });
  }}>
    <Field label="Posición (opcional)"><input name="position" maxLength={80} defaultValue={e.position ?? ''} /></Field>
    <Notice>{error}</Notice><Actions busy={busy} label="Guardar" />
  </form>;
}

/** Pasar a un socio a otra categoría que la de su edad, o volver a la que le toca. */
export function CategoryForm({ enrollment: e, seasonId, saved }: FormProps & { enrollment: Enrollment; seasonId: string | null }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const table = useClubQuery<AgeTable>(seasonId ? `/leagues/${e.leagueId}/equivalences?seasonId=${seasonId}` : null);
  const unavailable = <p>Las categorías de {e.leagueName} todavía no están confirmadas para esta temporada.</p>;
  if (!seasonId) return unavailable;
  return (
    <Loaded query={table}>
      {({ status, categories }) => status !== 'CONFIRMED' ? unavailable : (
        <form className="form" onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => {
            await api(`/enrollments/${e.id}/category-exception`, { method: 'PUT', body: { equivalenceId: form.get('category'), reason: form.get('reason') } });
            saved('Categoría cambiada para esta temporada.');
          });
        }}>
          <Field label={`Categoría en ${e.disciplineName}`}>
            <select name="category" required defaultValue={categories.find((c) => c.name === e.category?.name)?.id ?? ''}><option value="">Elegir</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name} ({yearsText(c).toLowerCase()})</option>)}</select>
          </Field>
          <Field label="Motivo" hint="Por ejemplo: refuerza la categoría mayor. Queda registrado."><input name="reason" required maxLength={500} /></Field>
          {e.category?.isException && <button type="button" className="link" disabled={busy} onClick={() => void run(async () => { await api(`/enrollments/${e.id}/category-exception`, { method: 'DELETE' }); saved('Volvió a la categoría de su edad.'); })}>Volver a la de su edad</button>}
          <Notice>{error}</Notice>
          <Actions busy={busy} label="Cambiar categoría" />
        </form>
      )}
    </Loaded>
  );
}

export function ScholarshipForm({ person, enrollments, saved }: FormProps & { person: Who; enrollments: Enrollment[] }) {
  const { api } = useClub();
  const { run, busy, error, setError } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = readDiscount(form.get('type') as DiscountValue['valueType'], String(form.get('value')));
    if (!value) return setError('Escribí un porcentaje de 1 a 100, o un importe como 5.000.');
    void run(async () => {
      await api(`/people/${person.id}/scholarships`, { method: 'POST', body: { ...value, disciplineId: form.get('discipline') || null, reason: form.get('reason'), validFrom: form.get('validFrom'), validTo: form.get('validTo') || null } });
      saved('Beca guardada. Rige desde la próxima emisión.');
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <DiscountFields full />
      <Field label="Sobre qué">
        <select name="discipline"><option value="">Todo, también la cuota social</option>{enrollments.filter((e) => !e.endedOn).map((e) => <option key={e.id} value={e.disciplineId}>Solo {e.disciplineName}</option>)}</select>
      </Field>
      <Field label="Motivo" hint="Lo ve solo el club."><input name="reason" required maxLength={1000} autoComplete="off" /></Field>
      <div className="grid">
        <Field label="Desde"><input name="validFrom" type="date" required defaultValue={today()} /></Field>
        <Field label="Hasta (opcional)"><input name="validTo" type="date" /></Field>
      </div>
      <Notice>{error}</Notice>
      <Actions busy={busy} label="Dar la beca" />
    </form>
  );
}
