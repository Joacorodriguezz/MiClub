import { useState, type ReactNode } from 'react';
import { Confirm, Dialog } from '../../shared/components/Dialog';
import { Loading, Notice, Section } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Account, Category, Person } from '../../shared/types/api';
import { day } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { PersonAccess } from '../invitations/PersonAccess';
import { PersonFields, readPerson } from '../people/PersonFields';
import { useAccess } from '../permissions/AccessContext';
import { PersonSports } from '../sports/PersonSports';

const PERSON_STATUS = { ACTIVE: 'Activo', SUSPENDED: 'Suspendido', INACTIVE: 'Baja' };

export function People({ account, saved }: { account: Account; saved: (message?: ReactNode) => void }) {
  const { api } = useClub();
  const { can } = useAccess();
  const categories = useClubQuery<{ categories: Category[] }>(can('members.edit') ? '/categories' : null);
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [access, setAccess] = useState<Person | null>(null);
  const [sports, setSports] = useState<Person | null>(null);
  const { run, busy, error, setError } = useAction();
  const edit = (target: typeof editing) => { setError(''); setEditing(target); };
  const send = (path: string, method: 'POST' | 'PATCH', body: unknown) => run(async () => {
    await api(path, { method, body });
    setEditing(null);
    saved();
  });
  const person = editing === 'new' || editing === null ? undefined : editing;
  return (
    <Section title="Socios de la cuenta" actions={can('members.edit') && <button type="button" className="link" onClick={() => edit('new')}>Sumar socio</button>}>
      <ul className="rows">
        {account.people.map((p) => (
          <li key={p.id} className="line">
            <div>
              <strong>{p.lastName}, {p.firstName}</strong> {p.status !== 'ACTIVE' && <span className="tag">{PERSON_STATUS[p.status]}</span>}
              <small>{p.categoryName}, {p.dni ? `DNI ${p.dni}` : 'sin DNI'}, desde el {day(p.joinedOn)}{p.leftOn && ` hasta el ${day(p.leftOn)}`}</small>
            </div>
            {p.status !== 'INACTIVE' && (
              <div className="row">
                <button type="button" className="link" onClick={() => setSports(p)}>Disciplinas y becas</button>
                {can('members.edit') && <button type="button" className="link" onClick={() => edit(p)}>Editar</button>}
                {can('people.invite') && <button type="button" className="link" onClick={() => setAccess(p)}>Acceso del socio</button>}
                {can('members.edit') && <button type="button" className="link" disabled={busy}
                  onClick={() => void send(`/people/${p.id}`, 'PATCH', { status: p.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>
                  {p.status === 'ACTIVE' ? 'Suspender' : 'Reactivar'}
                </button>}
                {can('members.edit') && <Confirm label="Dar de baja" title={`Dar de baja a ${p.firstName} ${p.lastName}`} question="La baja es definitiva. Su historia y sus deudas se conservan." disabled={busy}
                  onConfirm={() => void send(`/people/${p.id}`, 'PATCH', { status: 'INACTIVE' })} />}
              </div>
            )}
          </li>
        ))}
      </ul>
      {editing === null && <Notice>{error}</Notice>}
      {access && (
        <Dialog title={`Acceso de ${access.firstName} a sus cuotas`} onClose={() => setAccess(null)}>
          <PersonAccess personId={access.id} />
        </Dialog>
      )}
      {sports && (
        <Dialog title={`${sports.firstName} en el club`} onClose={() => setSports(null)}>
          <PersonSports person={sports} changed={() => saved()} edit={() => { setSports(null); edit(sports); }} />
        </Dialog>
      )}
      {editing !== null && (
        <Dialog title={person ? 'Editar socio' : 'Sumar socio a la cuenta'} onClose={() => setEditing(null)}>
          {!categories.data ? categories.error ? <Notice>{categories.error}</Notice> : <Loading /> : (
            <form className="form" onSubmit={(event) => {
              event.preventDefault();
              const body = readPerson(new FormData(event.currentTarget));
              void (person ? send(`/people/${person.id}`, 'PATCH', body) : send(`/accounts/${account.id}/people`, 'POST', body));
            }}>
              <PersonFields categories={categories.data.categories} person={person} />
              <Notice>{error}</Notice>
              <div className="dialog-actions"><button disabled={busy}>Guardar socio</button></div>
            </form>
          )}
        </Dialog>
      )}
    </Section>
  );
}
