import { useCallback, useEffect, useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { TransferData } from '../features/payments/OfflineWays';
import { NoticesSection } from '../features/payments/NoticesSection';
import { connectionNotice } from '../features/payments/openCheckouts';
import { useOpenCheckouts } from '../features/payments/useOpenCheckouts';
import { useAccess } from '../features/permissions/AccessContext';
import { Confirm } from '../shared/components/Dialog';
import { PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { CollectionMethod, NoticeAccount, TransferDetails } from '../shared/types/api';
import { moment, plural, shortDay } from '../shared/utils/format';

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

/** El control corre en el servidor: se mira cada 2 segundos, hasta medio minuto, si ya hay uno nuevo. */
const CHECK_MS = 2000;
const CHECKS = 15;
const CHECK_TEXT = {
  done: 'Listo: se compararon los pagos de los últimos tres días.',
  slow: 'El control todavía no terminó. Volvé a mirar en unos minutos.',
  recent: 'Ya se controlaron hace menos de un minuto. El resultado está abajo.',
  failed: 'El control que se pidió hace un momento no se pudo completar. Probá de nuevo en un minuto.',
};
const lastChecks = (methods: CollectionMethod[] | undefined) => (methods ?? []).map((m) => m.lastReconciliation?.at ?? '').join();

function Methods({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const { can } = useAccess();
  const query = useClubQuery<{ methods: CollectionMethod[] }>('/payment-methods');
  // Los avisos dependen de los mismos cambios que los medios: se piden acá para recargar siempre los dos.
  const notices = useClubQuery<{ accounts: NoticeAccount[] }>(owner ? '/payment-methods/notices' : null);
  const { reload: reloadMethods } = query;
  const { reload: reloadNotices } = notices;
  const reload = useCallback(() => { reloadMethods(); reloadNotices(); }, [reloadMethods, reloadNotices]);
  const { run, busy, error } = useAction();
  const [check, setCheck] = useState<{ before: string; looks: number } | keyof typeof CHECK_TEXT | null>(null);
  const checked = lastChecks(query.data?.methods);
  const failed = Boolean(query.error);
  useEffect(() => {
    if (check === null || typeof check === 'string') return;
    // No se puede saber cómo va: se deja de preguntar y queda solo el error.
    if (failed) { setCheck(null); return; }
    // Una recarga más al terminar: lo último que se pidió pudo salir antes que el resultado.
    if (checked !== check.before) { reload(); setCheck('done'); return; }
    if (check.looks >= CHECKS) { setCheck('slow'); return; }
    const timer = setTimeout(() => { reload(); setCheck({ ...check, looks: check.looks + 1 }); }, CHECK_MS);
    return () => clearTimeout(timer);
  }, [check, checked, reload, failed]);
  const change = (path: string, body: object) => void run(async () => {
    await api(path, { method: 'PUT', body });
    reload();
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
    reload();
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
                // Al dueño los avisos se le muestran abajo, uno por uno.
                const text = owner && !m.reconnectRequired ? null : connectionNotice(m);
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
              <Retained methods={methods} owner={owner} reload={reload} />
              {owner && methods.length > 1 && <p className="muted">Se usa uno por vez. Al conectar otro, ese pasa a ser el que ven los socios y el anterior queda conectado, para que se acrediten los pagos en camino.</p>}
              <Notice>{error}</Notice>
              {connecting.dialog}{disconnecting.dialog}
              {current?.capabilities.reconciliation && can('transfers.reconcile') && (
                <p><button type="button" className="secondary" disabled={busy || (check !== null && typeof check === 'object')} onClick={() => void run(async () => {
                  setCheck(null);
                  const { state } = await api<{ state: 'running' | 'done' | 'failed' }>('/payment-methods/reconcile', { method: 'POST', body: {} });
                  if (state === 'running') { setCheck({ before: checked, looks: 0 }); return; }
                  reload();
                  setCheck(state === 'done' ? 'recent' : 'failed');
                })}>Controlar pagos ahora</button></p>
              )}
              {check !== null && <Notice kind={check === 'done' ? 'ok' : 'info'}>{typeof check === 'string' ? CHECK_TEXT[check] : 'Estamos comparando los pagos de los últimos tres días.'}</Notice>}
              {methods.map((m) => m.lastReconciliation && <LastCheck key={m.id} name={m.name} last={m.lastReconciliation} />)}
              {owner && <NoticesSection query={notices} changed={reload} />}
            </>
          );
        }}
      </Loaded>
    </Section>
  );
}

/** Cuentas que el club cambió por otra y todavía tienen cobros en camino. */
function Retained({ methods, owner, reload }: { methods: CollectionMethod[]; owner: boolean; reload: () => void }) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  const removing = useOpenCheckouts({ title: 'Hay cobros abiertos', action: 'Quitar igual' });
  const accounts = methods.flatMap((m) => m.retainedAccounts.map((a) => ({ ...a, method: m })));
  if (accounts.length === 0) return null;
  return (
    <>
      <h3>Cuentas anteriores</h3>
      <p>Las guardamos para que se carguen los pagos que quedaron en camino. Después de la fecha se quitan solas.</p>
      <ul className="methods rows">
        {accounts.map(({ method: m, ...a }) => (
          <li key={`${m.id} ${a.providerAccountId}`}>
            <span><b>{m.name}, cuenta {a.providerAccountId}</b><small>{a.openCheckouts === 0 ? 'Sin cobros abiertos' : plural(a.openCheckouts, 'cobro abierto', 'cobros abiertos')}. Se usó hasta el {shortDay(a.retiredAt)} y se guarda hasta el {shortDay(a.keepUntil)}.</small></span>
            {owner && <button type="button" className="link" disabled={busy} aria-label={`Quitar la cuenta ${a.providerAccountId} de ${m.name}`} onClick={() => void run(async () => {
              await removing.guard((q) => api(`/payment-methods/${m.id}/retained-accounts/${encodeURIComponent(a.providerAccountId)}${q}`, { method: 'DELETE' }));
              reload();
            })}>Quitar</button>}
          </li>
        ))}
      </ul>
      <Notice>{error}</Notice>
      {removing.dialog}
    </>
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
