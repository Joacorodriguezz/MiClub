import { useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { NewClub } from '../layouts/OrganizationLayout/OrganizationLayout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { MercadoPago, Role } from '../shared/types/api';
import { moment } from '../shared/utils/format';
import { Confirm } from './AccountPage';

const ROLES = { OWNER: 'Dueño', ADMIN: 'Administrador' };

export function SettingsPage() {
  const { club, selectClub, reloadClubs } = useClub();
  const [adding, setAdding] = useState(false);
  const owner = club.role === 'OWNER';
  if (adding) return <NewClub created={(id) => { selectClub(id); reloadClubs(); }} />;
  return (
    <>
      <h1>Club</h1>
      {!owner && <Notice kind="info">Solo el dueño del club puede cambiar esta configuración.</Notice>}
      <MercadoPagoSection owner={owner} />
      <General owner={owner} />
      <Members owner={owner} />
      <AiUsage />
      <Activity />
      <p><button type="button" className="link" onClick={() => setAdding(true)}>Crear otro club</button></p>
    </>
  );
}

function MercadoPagoSection({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const query = useClubQuery<MercadoPago>('/mercado-pago');
  const { run, busy, error } = useAction();
  const [checking, setChecking] = useState(false);
  const connect = () => void run(async () => {
    window.location.assign((await api<{ url: string }>('/mercado-pago/connect', { method: 'POST', body: {} })).url);
  });
  return (
    <Section title="Mercado Pago">
      <Loaded query={query}>
        {(mp) => (
          <div className="card">
            {!mp.available ? <p>El cobro online no está configurado en este ambiente.</p> : mp.status === 'CONNECTED' ? (
              <>
                <p><span className="tag ok">Conectado</span> Cuenta {mp.providerUserId}. La plata va directo a esa cuenta.</p>
                <div className="row">
                  <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
                    await api('/mercado-pago/reconcile', { method: 'POST', body: {} });
                    setChecking(true);
                    setTimeout(query.reload, 5000);
                  })}>Controlar pagos ahora</button>
                  {owner && <Confirm label="Desconectar" question="Los links dejan de cobrar hasta volver a conectar." disabled={busy}
                    onConfirm={() => void run(async () => { await api('/mercado-pago', { method: 'DELETE' }); query.reload(); })} />}
                </div>
              </>
            ) : (
              <>
                <p>{mp.status === 'REVOKED' ? 'La conexión se cortó: hay que volver a autorizarla.' : 'Conectá la cuenta del club para cobrar por link. MiClub nunca toca la plata.'}</p>
                {owner && <button type="button" disabled={busy} onClick={connect}>Conectar Mercado Pago</button>}
              </>
            )}
            <Notice>{error}</Notice>
            {checking && <Notice kind="ok">Estamos comparando los pagos de los últimos tres días.</Notice>}
            {mp.lastReconciliation && (
              <>
                <p className="muted">Último control: {moment(mp.lastReconciliation.at)}. Pagos revisados: {mp.lastReconciliation.checkedCount}. Faltaban y se cargaron: {mp.lastReconciliation.createdCount}.</p>
                {mp.lastReconciliation.discrepancies.length > 0 && (
                  <Table caption="Diferencias para revisar" head={['Pago', { label: 'Importe', money: true }, 'Qué pasa']}>
                    {mp.lastReconciliation.discrepancies.map((d, i) => <tr key={i}><td>{d.reference}</td><td className="num"><Money cents={d.amountCents} /></td><td>{d.detail}</td></tr>)}
                  </Table>
                )}
              </>
            )}
          </div>
        )}
      </Loaded>
    </Section>
  );
}

function General({ owner }: { owner: boolean }) {
  const { api, reloadClubs } = useClub();
  const query = useClubQuery<{ name: string; dueDay: number }>('/organization');
  const { run, busy, error } = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <Section title="Datos del club">
      <Loaded query={query}>
        {(o) => (
          <form className="inline" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            setSaved(false);
            void run(async () => {
              await api('/organization', { method: 'PATCH', body: { name: form.get('name'), dueDay: Number(form.get('dueDay')) } });
              setSaved(true);
              reloadClubs();
            });
          }}>
            <Field label="Nombre"><input name="name" required maxLength={120} defaultValue={o.name} disabled={!owner} /></Field>
            <Field label="Día de vencimiento"><input name="dueDay" type="number" required min={1} max={28} defaultValue={o.dueDay} disabled={!owner} /></Field>
            {owner && <button disabled={busy}>Guardar datos</button>}
            <Notice>{error}</Notice>
            {saved && <Notice kind="ok">Datos guardados.</Notice>}
          </form>
        )}
      </Loaded>
    </Section>
  );
}

function Members({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const query = useClubQuery<{ members: { id: string; email: string; role: Role }[] }>('/members');
  const { run, busy, error } = useAction();
  return (
    <Section title="Quiénes administran">
      <Loaded query={query}>
        {({ members }) => (
          <ul className="list">
            {members.map((m) => (
              <li key={m.id} className="row between">
                <span>{m.email} <span className="tag">{ROLES[m.role]}</span></span>
                {owner && <Confirm label="Quitar" question="Pierde el acceso en el momento." disabled={busy}
                  onConfirm={() => void run(async () => { await api(`/members/${m.id}`, { method: 'DELETE' }); query.reload(); })} />}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      {owner && (
        <form className="inline" onSubmit={(event) => {
          event.preventDefault();
          const element = event.currentTarget;
          const body = Object.fromEntries(new FormData(element));
          void run(async () => {
            await api('/members', { method: 'POST', body });
            element.reset();
            query.reload();
          });
        }}>
          <Field label="Email" hint="Tiene que haber creado su cuenta antes."><input name="email" type="email" required /></Field>
          <Field label="Rol"><select name="role"><option value="ADMIN">Administrador</option><option value="OWNER">Dueño</option></select></Field>
          <button disabled={busy}>Sumar persona</button>
        </form>
      )}
      <Notice>{error}</Notice>
    </Section>
  );
}

interface AiMetrics {
  tokensThisMonth: number;
  monthlyBudget: number;
  tasks: { task: string; calls: number; p95_ms: number; invalid: number; errors: number }[];
  transfers: { accepted: number; corrected: number; discarded: number; manual: number };
}
const TASKS: Record<string, string> = { 'transfer-ranking': 'Transferencias', 'import-plan': 'Importador' };

/** Solo aparece cuando la IA se usó alguna vez. */
function AiUsage() {
  const query = useClubQuery<AiMetrics>('/ai/metrics');
  if (!query.data || query.data.tasks.length === 0) return null;
  const { tokensThisMonth, monthlyBudget, tasks, transfers } = query.data;
  return (
    <Section title="Uso de la IA">
      <p>Este mes se usó el {Math.round((tokensThisMonth / monthlyBudget) * 100)} % del presupuesto. Al llegar al 100 %, todo sigue a mano.</p>
      <p>Sugerencias de transferencias: {transfers.accepted} aceptadas, {transfers.corrected} corregidas, {transfers.discarded} descartadas.</p>
      <Table caption="Uso de la IA" head={['Tarea', { label: 'Consultas', money: true }, { label: 'Fallidas', money: true }, { label: 'Demora (p95)', money: true }]}>
        {tasks.map((t) => (
          <tr key={t.task}><td>{TASKS[t.task] ?? t.task}</td><td className="num">{t.calls}</td><td className="num">{t.invalid + t.errors}</td><td className="num">{(t.p95_ms / 1000).toFixed(1).replace('.', ',')} s</td></tr>
        ))}
      </Table>
    </Section>
  );
}

const ENTITIES: Record<string, string> = {
  organization: 'Club', membership: 'Acceso', person: 'Socio', account: 'Cuenta', category: 'Categoría', charge: 'Cargo', payment: 'Pago',
  billing_period: 'Período', payment_integration: 'Mercado Pago', import: 'Importación', transfer: 'Transferencia',
};
const ACTIONS: Record<string, string> = {
  create: 'alta', update: 'cambio', delete: 'baja', add: 'alta', remove: 'baja', 'set-price': 'precio nuevo', void: 'anulación',
  discount: 'bonificación', issue: 'emisión', connect: 'conexión', disconnect: 'desconexión', revoked: 'acceso revocado',
  confirm: 'confirmación', discard: 'descarte', 'provider-payment': 'cobro online', 'provider-reversal': 'devolución',
};

function Activity() {
  const query = useClubQuery<{ entries: { id: string; at: string; by: string | null; entity: string; action: string }[] }>('/audit-logs');
  return (
    <Section title="Actividad reciente">
      <Loaded query={query}>
        {({ entries }) => (
          <Table caption="Actividad" head={['Cuándo', 'Quién', 'Qué']}>
            {entries.map((e) => <tr key={e.id}><td>{moment(e.at)}</td><td>{e.by ?? 'Sistema'}</td><td>{ENTITIES[e.entity] ?? e.entity}: {ACTIONS[e.action] ?? e.action}</td></tr>)}
          </Table>
        )}
      </Loaded>
    </Section>
  );
}
