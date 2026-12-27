import { useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { InviteLink } from '../features/invitations/InviteLink';
import { LinkOf } from '../features/invitations/PersonAccess';
import { ColorField, type ClubColors } from '../features/organizations/ColorField';
import { NewClub } from '../layouts/OrganizationLayout/OrganizationLayout';
import { roleLabel } from '../features/organizations/roles';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { Invitation, InvitationCreated, MercadoPago, Role } from '../shared/types/api';
import { day, moment } from '../shared/utils/format';


export function SettingsPage() {
  const { club, selectClub, reloadClubs } = useClub();
  const [adding, setAdding] = useState(false);
  const owner = club.role === 'OWNER';
  return (
    <>
      <PageHeader title="Configuración" back={{ to: '/club', label: 'El club' }} />
      {!owner && <Notice kind="info">Solo el dueño del club puede cambiar esta configuración.</Notice>}
      <MercadoPagoSection owner={owner} />
      <General owner={owner} />
      <ClubColor owner={owner} />
      <Members owner={owner} />
      <AiUsage />
      <Activity />
      <Section title="Otro club">
        <div className="sheet line">
          <p>¿Administrás más de un club? Cada uno tiene su padrón y su cuenta de Mercado Pago por separado.</p>
          <button type="button" className="secondary" onClick={() => setAdding(true)}>Crear otro club</button>
        </div>
      </Section>
      {adding && <Dialog title="Club nuevo" onClose={() => setAdding(false)}><NewClub created={(id) => { setAdding(false); selectClub(id); reloadClubs(); }} /></Dialog>}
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
          <div className="sheet">
            {!mp.available ? <p>El cobro online no está configurado en este ambiente.</p> : mp.status === 'CONNECTED' ? (
              <>
                <p><span className="tag ok">Conectado</span></p>
                <p>Cuenta {mp.providerUserId}. La plata va directo a esa cuenta.</p>
                <div className="row">
                  <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
                    await api('/mercado-pago/reconcile', { method: 'POST', body: {} });
                    setChecking(true);
                    setTimeout(query.reload, 5000);
                  })}>Controlar pagos ahora</button>
                  {owner && <Confirm label="Desconectar" title="Desconectar Mercado Pago" question="Los socios no van a poder pagar por link hasta que vuelvas a conectar la cuenta." disabled={busy}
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
          <form className="sheet inline" onSubmit={(event) => {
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
            <Field label="Día de vencimiento" hint="Del 1 al 28 de cada mes."><input name="dueDay" type="number" required min={1} max={28} defaultValue={o.dueDay} disabled={!owner} /></Field>
            {owner && <button className="secondary" disabled={busy}>Guardar datos</button>}
            <Notice>{error}</Notice>
            {saved && <Notice kind="ok">Datos guardados.</Notice>}
          </form>
        )}
      </Loaded>
    </Section>
  );
}

function ClubColor({ owner }: { owner: boolean }) {
  const { club, api, reloadClubs } = useClub();
  const [colors, setColors] = useState<ClubColors>({ color: club.color, secondaryColor: club.secondaryColor });
  const changed = colors.color !== club.color || colors.secondaryColor !== club.secondaryColor;
  const { run, busy, error } = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <Section title="Colores">
      <form className="sheet form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await api('/organization', { method: 'PATCH', body: colors });
          setSaved(true);
          reloadClubs();
        });
      }}>
        <ColorField name={club.name} value={colors} disabled={!owner || busy} onChange={(next) => { setColors(next); setSaved(false); }} />
        {owner && <button className="secondary" disabled={busy || !colors.color || !changed}>Guardar colores</button>}
        <Notice>{error}</Notice>
        {saved && <Notice kind="ok">Colores guardados.</Notice>}
      </form>
    </Section>
  );
}

function StaffInvitations() {
  const { api } = useClub();
  const query = useClubQuery<{ invitations: Invitation[] }>('/members/invitations');
  const { run, busy, error } = useAction();
  const [created, setCreated] = useState<InvitationCreated | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  return (
    <div style={{ marginTop: 'var(--e4)' }}>
      <form className="sheet inline" onSubmit={(event) => {
        event.preventDefault();
        const element = event.currentTarget;
        const body = Object.fromEntries(new FormData(element));
        void run(async () => {
          setCreated(await api<InvitationCreated>('/members/invitations', { method: 'POST', body }));
          element.reset();
          query.reload();
        });
      }}>
        <Field label="Invitar al equipo" hint="Recibe un link para crear su contraseña. Va a poder administrar cobranza y padrón."><input name="email" type="email" required /></Field>
        <button className="secondary" disabled={busy}>Invitar</button>
      </form>
      <Notice>{error}</Notice>
      {created?.link && <InviteLink link={created.link} />}
      {created && !created.link && <Notice kind="ok">Invitación enviada a {created.email}.</Notice>}
      <Loaded query={query}>
        {({ invitations }) => invitations.length > 0 ? (
          <ul className="rows">
            {invitations.map((i) => (
              <li key={i.id} className="line">
                <span>{i.email} <span className="tag wait">Invitación pendiente</span><small>Vence el {day(i.expiresAt)}</small></span>
                <span className="row">
                  <button type="button" className="link" onClick={() => setShown(shown === i.id ? null : i.id)}>Ver link</button>
                  <button type="button" className="link" disabled={busy} onClick={() => void run(async () => { await api(`/members/invitations/${i.id}`, { method: 'DELETE' }); query.reload(); })}>Cancelar</button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </Loaded>
      {shown && <LinkOf path={`/members/invitations/${shown}/link`} />}
    </div>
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
          <ul className="rows">
            {members.map((m) => (
              <li key={m.id} className="line">
                <span>{m.email} <span className="tag">{roleLabel(m.role)}</span></span>
                {owner && <Confirm label="Quitar" title={`Quitar a ${m.email}`} question="Pierde el acceso en el momento. Lo que hizo queda en la actividad." disabled={busy}
                  onConfirm={() => void run(async () => { await api(`/members/${m.id}`, { method: 'DELETE' }); query.reload(); })} />}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      {owner && <StaffInvitations />}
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
      <div className="sheet"><p>Este mes se usó el {Math.round((tokensThisMonth / monthlyBudget) * 100)} % del presupuesto. Al llegar al 100 %, todo sigue a mano.</p>
      <p>Sugerencias de transferencias: {transfers.accepted} aceptadas, {transfers.corrected} corregidas, {transfers.discarded} descartadas.</p></div>
      <div style={{ height: 'var(--e4)' }} />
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
          <Table caption="Actividad" head={['Cuándo', { label: 'Quién', wideOnly: true }, 'Qué']}>
            {entries.map((e) => <tr key={e.id}><td>{moment(e.at)}</td><td className="wide-only">{e.by ?? 'Sistema'}</td><td>{ENTITIES[e.entity] ?? e.entity}: {ACTIONS[e.action] ?? e.action}<small className="narrow-only">{e.by ?? 'Sistema'}</small></td></tr>)}
          </Table>
        )}
      </Loaded>
    </Section>
  );
}
