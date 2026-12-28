import { useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { TransferData } from '../features/payments/OfflineWays';
import { connectionNotice } from '../features/payments/openCheckouts';
import { useOpenCheckouts } from '../features/payments/useOpenCheckouts';
import { useAccess } from '../features/permissions/AccessContext';
import { Confirm } from '../shared/components/Dialog';
import { PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { CollectionMethod, TransferDetails } from '../shared/types/api';
import { moment, plural } from '../shared/utils/format';

/** Cómo le pagan al club: el medio de cobro de la app y los datos para transferir por fuera. */
export function CollectionPage() {
  const { role, can } = useAccess();
  const owner = role === 'OWNER';
  return (
    <>
      <PageHeader title="Medio de cobro" back={{ to: '/club', label: 'Configuración' }} />
      {can('finance.view') && <Methods owner={owner} />}
      <TransferSection owner={owner} />
    </>
  );
}

function state(m: CollectionMethod): string {
  if (m.reconnectRequired) return 'Sin conexión: hay que volver a conectarlo';
  if (m.status === 'REVOKED') return 'Desconectado';
  if (m.status === 'NOT_CONNECTED') return 'Sin conectar';
  return m.active ? 'En uso' : 'Conectado, sin uso';
}

function Methods({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const { can } = useAccess();
  const query = useClubQuery<{ methods: CollectionMethod[] }>('/payment-methods');
  const { run, busy, error } = useAction();
  const [checking, setChecking] = useState(false);
  const change = (path: string, body: object) => void run(async () => {
    await api(path, { method: 'PUT', body });
    query.reload();
  });
  const connecting = useOpenCheckouts({ title: 'Cambiar de cuenta', action: 'Cambiar igual' });
  const disconnecting = useOpenCheckouts({ title: 'Hay cobros abiertos', action: 'Desconectar igual' });
  const connect = (m: CollectionMethod) => void run(async () => {
    const answer = await connecting.guard((q) => api<{ url: string }>(`/payment-methods/${m.id}/connect${q}`, { method: 'POST', body: {} }));
    if (answer) window.location.assign(answer.url);
  });
  // Si ya vio cuántos cobros hay abiertos, no se le pregunta dos veces.
  const disconnect = (m: CollectionMethod) => void run(async () => {
    await disconnecting.guard((q) => api(`/payment-methods/${m.id}${m.openCheckouts > 0 ? '?confirm=true' : q}`, { method: 'DELETE' }));
    query.reload();
  });
  return (
    <Section title="Pagos desde la app">
      <Loaded query={query}>
        {({ methods }) => {
          if (methods.length === 0) return <p>El cobro desde la app no está configurado en este ambiente.</p>;
          const current = methods.find((m) => m.ready);
          return (
            <>
              {methods.map((m) => {
                const text = connectionNotice(m);
                return text && <Notice key={m.id}>{text}{!owner && ' Lo hace el dueño del club.'}</Notice>;
              })}
              <p>{current ? `Los socios pagan con ${current.name}. La plata va directo a la cuenta del club.` : `Los socios no pueden pagar desde la app. ${owner ? 'Conectá una cuenta del club: la plata va directo ahí.' : 'La cuenta la conecta el dueño del club.'}`}</p>
              <ul className="methods rows">
                {methods.map((m) => (
                  <li key={m.id}>
                    <span><b>{m.name}</b><small>{state(m)}{m.status === 'CONNECTED' && m.connectedAt && `, desde el ${moment(m.connectedAt)}`}</small></span>
                    {owner && (
                      <span className="row">
                        {m.status !== 'CONNECTED' && <button type="button" className={current ? 'secondary' : undefined} disabled={busy} onClick={() => connect(m)}>Conectar {m.name}</button>}
                        {m.status === 'CONNECTED' && !m.active && <button type="button" className="secondary" disabled={busy} onClick={() => change('/payment-methods/active', { provider: m.id })}>Usar {m.name}</button>}
                        {(m.status === 'CONNECTED' || m.reconnectRequired) && (
                          <Confirm label="Desconectar" title={`Desconectar ${m.name}`} disabled={busy} onConfirm={() => disconnect(m)}
                            question={`${m.active ? 'Los socios no van a poder pagar desde la app hasta que conectes un medio de cobro. ' : ''}${m.openCheckouts > 0 ? `Hay ${plural(m.openCheckouts, 'cobro abierto', 'cobros abiertos')}. ` : ''}Los pagos de ${m.name} que todavía estén en camino no se van a acreditar solos. Para cambiar de medio no hace falta desconectar este.`} />
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {owner && methods.length > 1 && <p className="muted">Se usa uno por vez. Al conectar otro, ese pasa a ser el que ven los socios y el anterior queda conectado, para que se acrediten los pagos en camino.</p>}
              <Notice>{error}</Notice>
              {connecting.dialog}{disconnecting.dialog}
              {current?.capabilities.reconciliation && can('transfers.reconcile') && (
                <p><button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
                  await api('/payment-methods/reconcile', { method: 'POST', body: {} });
                  setChecking(true);
                  setTimeout(query.reload, 5000);
                })}>Controlar pagos ahora</button></p>
              )}
              {checking && <Notice kind="ok">Estamos comparando los pagos de los últimos tres días.</Notice>}
              {methods.map((m) => m.lastReconciliation && <LastCheck key={m.id} name={m.name} last={m.lastReconciliation} />)}
            </>
          );
        }}
      </Loaded>
    </Section>
  );
}

function LastCheck({ name, last }: { name: string; last: NonNullable<CollectionMethod['lastReconciliation']> }) {
  return (
    <>
      <p className="muted">Último control de {name}: {moment(last.at)}. Pagos revisados: {last.checkedCount}. Faltaban y se cargaron: {last.createdCount}.</p>
      {last.discrepancies.length > 0 && (
        <Table caption={`Diferencias para revisar en ${name}`} head={['Pago', { label: 'Importe', money: true }, 'Qué pasa']}>
          {last.discrepancies.map((d, i) => <tr key={i}><td>{d.reference}</td><td className="num"><Money cents={d.amountCents} /></td><td>{d.detail}</td></tr>)}
        </Table>
      )}
    </>
  );
}

/** A dónde transfieren los socios. Lo cambia solo el dueño: define a dónde va la plata. */
function TransferSection({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const query = useClubQuery<{ transfer: TransferDetails | null }>('/transfer-details');
  const { run, busy, error } = useAction();
  const [editing, setEditing] = useState(false);
  return (
    <Section title="Datos para transferir" actions={owner && query.data && !editing && <button type="button" className="link" onClick={() => setEditing(true)}>{query.data.transfer ? 'Cambiar' : 'Cargar'}</button>}>
      <Loaded query={query}>
        {({ transfer: t }) => !editing ? (
          t ? <TransferData transfer={t} /> : <p>El club no cargó a dónde transferir. {owner ? 'Si los cargás, los socios los ven en la app y en el link de pago.' : 'Los puede cargar el dueño del club.'}</p>
        ) : (
          <form className="form" onSubmit={(event) => {
            event.preventDefault();
            const body = Object.fromEntries(new FormData(event.currentTarget));
            void run(async () => {
              await api('/transfer-details', { method: 'PUT', body });
              setEditing(false);
              query.reload();
            });
          }}>
            <div className="grid">
              <Field label="Alias"><input name="alias" maxLength={20} autoCapitalize="none" autoComplete="off" spellCheck={false} defaultValue={t?.alias ?? ''} /></Field>
              <Field label="CBU o CVU" hint="22 números. Con el alias o con este alcanza."><input name="cbu" inputMode="numeric" maxLength={40} autoComplete="off" defaultValue={t?.cbu ?? ''} /></Field>
              <Field label="Titular" hint="Como aparece en el banco o la billetera."><input name="holder" maxLength={120} autoComplete="off" defaultValue={t?.holder ?? ''} /></Field>
              <Field label="Aclaración (opcional)" hint="Por ejemplo, a dónde mandar el comprobante."><input name="notes" maxLength={300} autoComplete="off" defaultValue={t?.notes ?? ''} /></Field>
            </div>
            <p>Revisalos bien: ahí van a transferir los socios. El cambio queda en la actividad del club. Para dejar de mostrarlos, borrá todo.</p>
            <Notice>{error}</Notice>
            <div className="row"><button className="secondary" disabled={busy}>Guardar datos para transferir</button><button type="button" className="link" onClick={() => setEditing(false)}>Cancelar</button></div>
          </form>
        )}
      </Loaded>
    </Section>
  );
}
