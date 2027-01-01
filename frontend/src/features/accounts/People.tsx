import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Dialog } from '../../shared/components/Dialog';
import { Loaded, Notice, Section } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Account, Category } from '../../shared/types/api';
import { day } from '../../shared/utils/format';
import { useClub, useClubQuery } from '../auth/AuthContext';
import { dniText, PERSON_STATUS } from '../people/person';
import { PersonFields, readPerson } from '../people/PersonFields';
import { useAccess } from '../permissions/AccessContext';

/** Quiénes comparten la cuenta. Lo de cada uno (disciplinas, becas, acceso) está en su ficha. */
export function People({ account, saved }: { account: Account; saved: (message?: ReactNode) => void }) {
  const { can } = useAccess();
  const [adding, setAdding] = useState(false);
  return (
    <Section title="Comparten la cuenta" actions={can('members.edit') && <button type="button" className="link" onClick={() => setAdding(true)}>Sumar socio</button>}>
      <table className="stack">
        <thead><tr><th scope="col">Socio</th><th scope="col">Tipo</th><th scope="col">DNI</th><th scope="col">Desde</th></tr></thead>
        <tbody>
          {account.people.map((p) => (
            <tr key={p.id} className="row-link">
              <th scope="row" className="name"><Link className="open" to={`/socios/${p.id}`}>{p.lastName}, {p.firstName}</Link>{p.status !== 'ACTIVE' && <small>{PERSON_STATUS[p.status]}{p.leftOn && ` el ${day(p.leftOn)}`}</small>}</th>
              <td className="under">{p.categoryName}</td>
              <td className="side">{p.dni ? dniText(p.dni) : 'Falta el DNI'}</td>
              <td className="off-phone">{day(p.joinedOn)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding && <Dialog title="Sumar socio a la cuenta" onClose={() => setAdding(false)}><JoinAccount accountId={account.id} saved={(text) => { setAdding(false); saved(text); }} /></Dialog>}
    </Section>
  );
}

/** Alta de otra persona en una cuenta que ya existe. */
export function JoinAccount({ accountId, saved }: { accountId: string; saved: (message: string) => void }) {
  const { api } = useClub();
  const categories = useClubQuery<{ categories: Category[] }>('/categories');
  const { run, busy, error } = useAction();
  return (
    <Loaded query={categories}>
      {(c) => (
        <form className="form" onSubmit={(event) => {
          event.preventDefault();
          const body = readPerson(new FormData(event.currentTarget));
          void run(async () => { await api(`/accounts/${accountId}/people`, { method: 'POST', body }); saved(`${String(body.firstName)} comparte la cuenta.`); });
        }}>
          <p>La deuda y los pagos de los dos quedan juntos. Es para un socio nuevo.</p>
          <p className="muted">Si la cuota de este mes ya se emitió, la suya sale aparte, según las reglas de cobro del club.</p>
          <PersonFields categories={c.categories} />
          <Notice>{error}</Notice>
          <div className="dialog-actions"><button disabled={busy}>Guardar socio</button></div>
        </form>
      )}
    </Loaded>
  );
}
