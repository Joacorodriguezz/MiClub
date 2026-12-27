import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Confirm } from '../../shared/components/Dialog';
import { Done } from '../../shared/components/layout';
import { Field, Loaded, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Person } from '../../shared/types/api';
import { capital, day, today } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { useAccess } from '../permissions/AccessContext';
import { DiscountFields } from './DiscountFields';
import { EndScholarship } from './EndScholarship';
import { readDiscount, scholarshipText, yearsText, type AgeTable, type Discipline, type Discounts, type DiscountValue, type Enrollment } from './sports';

type Panel = { kind: 'enroll' } | { kind: 'scholarship' } | { kind: 'category'; enrollment: Enrollment } | null;

/** Qué hace un socio en el club: disciplinas, en qué categoría juega y si tiene beca. */
export function PersonSports({ person, changed, edit }: { person: Person; changed: () => void; edit: () => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const query = useClubQuery<{ seasonId: string | null; enrollments: Enrollment[] }>(`/people/${person.id}/enrollments`);
  const disciplines = useClubQuery<{ disciplines: Discipline[] }>('/disciplines');
  const discounts = useClubQuery<Discounts>(can(['finance.view', 'pricing.manage']) ? '/discounts' : null);
  const [panel, setPanel] = useState<Panel>(null);
  const [done, setDone] = useState('');
  const { run, busy, error } = useAction();
  const edits = can('members.edit') && person.status !== 'INACTIVE';
  const saved = (text: string) => { setPanel(null); setDone(text); query.reload(); discounts.reload(); changed(); };
  const open = (next: Panel) => () => { setDone(''); setPanel(next); };

  if (panel?.kind === 'enroll') return <EnrollForm person={person} disciplines={disciplines.data?.disciplines ?? []} taken={query.data?.enrollments ?? []} saved={saved} cancel={open(null)} />;
  if (panel?.kind === 'scholarship') return <ScholarshipForm person={person} enrollments={query.data?.enrollments ?? []} saved={saved} cancel={open(null)} />;
  if (panel?.kind === 'category') return <CategoryForm enrollment={panel.enrollment} seasonId={query.data?.seasonId ?? null} saved={saved} cancel={open(null)} />;
  const scholarships = discounts.data?.scholarships.filter((s) => s.personId === person.id) ?? [];
  const none = disciplines.data?.disciplines.length === 0;
  return (
    <>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ enrollments }) => enrollments.length === 0 ? <p>{none ? 'El club todavía no cargó disciplinas.' : `${person.firstName} no está en ninguna disciplina.`}{none && can('pricing.manage') && <> <Link to="/disciplinas">Cargar disciplinas</Link></>}</p> : (
          <ul className="rows">
            {enrollments.map((e) => (
              <li key={e.id}>
                <div><b>{e.disciplineName}{e.category && ` ${e.category.name}`}</b>
                  <small>{e.leagueName}. {e.endedOn ? `Dejó el ${day(e.endedOn)}` : `Desde el ${day(e.startedOn)}`}{!e.endedOn && !e.category && '. Sin categoría esta temporada'}</small>
                  {e.category?.isException && !e.endedOn && <small>Categoría elegida por el club: {e.exceptionReason}</small>}
                </div>
                {edits && !e.endedOn && (
                  <div className="more-actions">
                    <button type="button" className="link" onClick={open({ kind: 'category', enrollment: e })}>Cambiar de categoría</button>
                    <Confirm label="Dejar la disciplina" title={`${person.firstName} deja ${e.disciplineName}`} question="Desde el mes que viene no se le cobra más. Lo que debe hasta hoy queda." disabled={busy}
                      onConfirm={() => void run(async () => { await api(`/enrollments/${e.id}/end`, { method: 'POST', body: {} }); saved(`${person.firstName} dejó ${e.disciplineName}.`); })} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <Notice>{error || disciplines.error || discounts.error}</Notice>
      {scholarships.length > 0 && (
        <>
          <h3 className="section">Beca</h3>
          <ul className="rows">
            {scholarships.map((s) => (
              <li key={s.id} className="line price-line"><div>{capital(scholarshipText(s))}<small>{s.reason}{s.validTo && `. Hasta el ${day(s.validTo)}`}</small></div><EndScholarship id={s.id} name={person.firstName} saved={saved} /></li>
            ))}
          </ul>
        </>
      )}
      {edits && !person.birthDate && !none && <Notice kind="info">Para anotarlo en una disciplina falta la fecha de nacimiento: de ahí sale la categoría. <button type="button" className="link" onClick={edit}>Cargarla</button></Notice>}
      <div className="dialog-actions">
        {can('discounts.manage') && person.status !== 'INACTIVE' && <button type="button" className="secondary" onClick={open({ kind: 'scholarship' })}>Dar una beca</button>}
        {edits && person.status === 'ACTIVE' && person.birthDate && disciplines.data && !none && <button type="button" onClick={open({ kind: 'enroll' })}>Anotar en una disciplina</button>}
      </div>
    </>
  );
}

interface FormProps { saved: (text: string) => void; cancel: () => void }
const Actions = ({ busy, label, cancel }: { busy: boolean; label: string; cancel: () => void }) => (
  <div className="dialog-actions"><button type="button" className="secondary" onClick={cancel}>Volver</button><button disabled={busy}>{label}</button></div>
);

function EnrollForm({ person, disciplines, taken, saved, cancel }: FormProps & { person: Person; disciplines: Discipline[]; taken: Enrollment[] }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const free = disciplines.filter((d) => !taken.some((e) => e.disciplineId === d.id && !e.endedOn));
  const [id, setId] = useState(free.length === 1 ? free[0]!.id : '');
  const discipline = free.find((d) => d.id === id);
  if (free.length === 0) return <><p>{person.firstName} ya está en todas las disciplinas del club.</p><div className="dialog-actions"><button type="button" className="secondary" onClick={cancel}>Volver</button></div></>;
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(async () => {
        await api(`/people/${person.id}/enrollments`, { method: 'POST', body: { disciplineId: id, leagueId: form.get('league'), startedOn: form.get('startedOn') } });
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
      <Notice>{error}</Notice>
      <Actions busy={busy || !discipline || discipline.leagues.length === 0} label="Anotar" cancel={cancel} />
    </form>
  );
}

/** Pasar a un socio a otra categoría que la de su edad, o volver a la que le toca. */
function CategoryForm({ enrollment: e, seasonId, saved, cancel }: FormProps & { enrollment: Enrollment; seasonId: string | null }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const table = useClubQuery<AgeTable>(seasonId ? `/leagues/${e.leagueId}/equivalences?seasonId=${seasonId}` : null);
  const unavailable = <><p>Las categorías de {e.leagueName} todavía no están confirmadas para esta temporada.</p><div className="dialog-actions"><button type="button" className="secondary" onClick={cancel}>Volver</button></div></>;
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
          <Actions busy={busy} label="Cambiar categoría" cancel={cancel} />
        </form>
      )}
    </Loaded>
  );
}

function ScholarshipForm({ person, enrollments, saved, cancel }: FormProps & { person: Person; enrollments: Enrollment[] }) {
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
      <Field label="Motivo" hint="Lo ve el club, no la familia."><input name="reason" required maxLength={1000} autoComplete="off" /></Field>
      <div className="grid two">
        <Field label="Desde"><input name="validFrom" type="date" required defaultValue={today()} /></Field>
        <Field label="Hasta (opcional)"><input name="validTo" type="date" /></Field>
      </div>
      <Notice>{error}</Notice>
      <Actions busy={busy} label="Dar la beca" cancel={cancel} />
    </form>
  );
}
