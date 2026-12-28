import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMember, useMemberQuery } from '../features/auth/MemberContext';
import { Empty } from '../shared/components/layout';
import { Loaded, Money, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { MemberAccount, MemberCharge } from '../shared/types/api';
import { day, shortMonth } from '../shared/utils/format';

/** Selector de cuenta: una persona puede tener a su cargo más de una familia. */
export function useSelectedAccount(accounts: MemberAccount[]) {
  const [chosen, setChosen] = useState<string | null>(null);
  const account = accounts.find((a) => a.id === chosen) ?? accounts[0] ?? null;
  return { account, choose: setChosen };
}

export function MemberHomePage() {
  const accounts = useMemberQuery<{ accounts: MemberAccount[] }>('/me/accounts');
  return (
    <>
      <Loaded query={accounts}>
        {({ accounts: list }) => list.length === 0
          ? <Empty title="No hay cuentas para mostrar">Cuando el club te vincule con un socio, vas a ver acá sus cuotas.</Empty>
          : <Home accounts={list} />}
      </Loaded>
    </>
  );
}

function Home({ accounts }: { accounts: MemberAccount[] }) {
  const { account, choose } = useSelectedAccount(accounts);
  const [params] = useSearchParams();
  const returning = params.get('volver') !== null;
  if (!account) return null;
  return (
    <>
      <h1>{account.name}</h1>
      {accounts.length > 1 && (
        <label className="field">
          <span>Cuenta</span>
          <select value={account.id} onChange={(e) => choose(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      )}
      <p className="muted" data-testid="people">{account.people.map((p) => p.firstName).join(', ')}</p>
      {returning && <Notice kind="info">Si ya pagaste, el club lo ve apenas Mercado Pago lo confirma. Recargá en un momento.</Notice>}
      <Account key={account.id} account={account} />
    </>
  );
}

function Account({ account }: { account: MemberAccount }) {
  const { api } = useMember();
  const charges = useMemberQuery<{ charges: MemberCharge[] }>(`/me/accounts/${account.id}/charges`);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  useEffect(() => { setSkipped(new Set()); }, [account.id]);
  return (
    <Loaded query={charges}>
      {({ charges: all }) => {
        const open = all.filter((c) => c.outstandingCents > 0);
        const chosen = open.filter((c) => !skipped.has(c.id));
        const total = chosen.reduce((sum, c) => sum + c.outstandingCents, 0);
        if (open.length === 0) {
          return (
            <div className="pay-done" role="status">
              <span className="stamp">Al día</span>
              <p><strong>No tenés nada pendiente. ¡Gracias!</strong></p>
            </div>
          );
        }
        return (
          <>
            <p className="muted">Elegí qué cuotas querés pagar ahora.</p>
            <ul className="coupons">
              {open.map((c) => (
                <li key={c.id}>
                  <label className={skipped.has(c.id) ? 'ticket coupon off' : 'ticket coupon'}>
                    <span className={`stub ${c.overdue ? 'bad' : 'wait'}`}>
                      <input type="checkbox" checked={!skipped.has(c.id)} disabled={busy} onChange={() => {
                        const next = new Set(skipped);
                        if (!next.delete(c.id)) next.add(c.id);
                        setSkipped(next);
                      }} />
                      <span>{shortMonth(Number(c.dueDate.slice(5, 7)))}</span>
                    </span>
                    <span className="ticket-body">
                      <span><strong>{c.concept}</strong><small>{c.overdue ? 'Venció' : 'Vence'} el {day(c.dueDate)}{c.status === 'PARTIAL' ? ', pagada en parte' : ''}</small></span>
                      <Money cents={c.outstandingCents} />
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="pay-total">
              <p><strong>Total</strong><Money cents={total} big /></p>
              <Notice>{error}</Notice>
              <button type="button" className="wide" disabled={busy || chosen.length === 0} onClick={() => void run(async () => {
                const { url } = await api<{ url: string }>(`/me/accounts/${account.id}/checkout`, { method: 'POST', body: { chargeIds: chosen.map((c) => c.id) } });
                window.location.assign(url);
              })}>{busy ? 'Abriendo el pago…' : chosen.length === 0 ? 'Elegí al menos una cuota' : 'Pagar con Mercado Pago'}</button>
              <small>Pagás en el sitio de Mercado Pago y la plata va directo a la cuenta del club.</small>
            </div>
          </>
        );
      }}
    </Loaded>
  );
}
