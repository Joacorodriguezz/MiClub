import { useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { useAccess } from '../features/permissions/AccessContext';
import { ColorField, type ClubColors } from '../features/organizations/ColorField';
import { NewClub } from '../layouts/OrganizationLayout/OrganizationLayout';
import { Confirm, Dialog } from '../shared/components/Dialog';
import { PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Section, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { MercadoPago, TransferDetails } from '../shared/types/api';
import { TransferData } from '../features/payments/OfflineWays';
import { moment } from '../shared/utils/format';
import { PROVIDER } from '../shared/utils/provider';

export function SettingsPage() {
  const { selectClub, reloadClubs } = useClub();
  const { role, can, label } = useAccess();
  const [adding, setAdding] = useState(false);
  const owner = role === 'OWNER';
  const settings = can('club.settings');
  return (
    <>
      <PageHeader title="Datos del club" back={{ to: '/club', label: 'Configuración' }} />
      {!settings && <Notice kind="info">Para cambiar los datos del club te falta el permiso «{label('club.settings')}». Pedíselo al dueño del club.</Notice>}
      {can('finance.view') && <MercadoPagoSection owner={owner} />}
      <TransferSection owner={owner} />
      <General owner={settings} />
      <CardRule owner={settings} />
      <ClubColor owner={settings} />
      {settings && <AiUsage />}
      <Section title="Otro club">
        <div className="sheet line">
          <p>¿Administrás más de un club? Cada uno tiene su padrón y su cuenta para cobrar por separado.</p>
          <button type="button" className="secondary" onClick={() => setAdding(true)}>Crear otro club</button>
        </div>
      </Section>
      {adding && <Dialog title="Club nuevo" onClose={() => setAdding(false)}><NewClub created={(id) => { setAdding(false); selectClub(id); reloadClubs(); }} /></Dialog>}
    </>
  );
}

function MercadoPagoSection({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const { can } = useAccess();
  const query = useClubQuery<MercadoPago>('/mercado-pago');
  const { run, busy, error } = useAction();
  const [checking, setChecking] = useState(false);
  const connect = () => void run(async () => {
    window.location.assign((await api<{ url: string }>('/mercado-pago/connect', { method: 'POST', body: {} })).url);
  });
  return (
    <Section title={`Cobro online con ${PROVIDER}`}>
      <Loaded query={query}>
        {(mp) => (
          <div className="sheet">
            {!mp.available ? <p>El cobro online no está configurado en este ambiente.</p> : mp.status === 'CONNECTED' ? (
              <>
                <p><span className="tag ok">Conectado</span></p>
                <p>Cuenta {mp.providerUserId}. La plata va directo a esa cuenta.</p>
                <div className="row">
                  {can('transfers.reconcile') && <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
                    await api('/mercado-pago/reconcile', { method: 'POST', body: {} });
                    setChecking(true);
                    setTimeout(query.reload, 5000);
                  })}>Controlar pagos ahora</button>}
                  {owner && <Confirm label="Desconectar" title={`Desconectar ${PROVIDER}`} question="Los socios no van a poder pagar por link hasta que vuelvas a conectar la cuenta." disabled={busy}
                    onConfirm={() => void run(async () => { await api('/mercado-pago', { method: 'DELETE' }); query.reload(); })} />}
                </div>
              </>
            ) : (
              <>
                <p>{mp.status === 'REVOKED' ? 'La conexión se cortó: hay que volver a autorizarla.' : 'Conectá la cuenta del club para cobrar por link. MiClub nunca toca la plata.'}</p>
                {owner && <button type="button" disabled={busy} onClick={connect}>Conectar {PROVIDER}</button>}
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

/** Si el carnet vale con cuotas vencidas. */
function CardRule({ owner }: { owner: boolean }) {
  const { api } = useClub();
  const query = useClubQuery<{ cardValidWithDebt: boolean }>('/organization');
  const { run, busy, error } = useAction();
  return (
    <Section title="Carnet">
      <Loaded query={query}>
        {({ cardValidWithDebt }) => (
          <>
            <label className="option">
              <input type="checkbox" checked={cardValidWithDebt} disabled={!owner || busy} onChange={(e) => {
                const value = e.target.checked;
                void run(async () => { await api('/organization', { method: 'PATCH', body: { cardValidWithDebt: value } }); query.reload(); });
              }} />
              <span>El carnet vale aunque el socio tenga cuotas vencidas<small>Quien lo verifica ve siempre si está al día. Se mira cada socio por separado: a un chico no lo marca la deuda de un hermano.</small></span>
            </label>
            <Notice>{error}</Notice>
          </>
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
