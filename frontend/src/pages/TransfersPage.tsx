import { useDeferredValue, useEffect, useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, Transfer } from '../shared/types/api';
import { day, parseTransfers, pesos } from '../shared/utils/format';

export function TransfersPage() {
  const query = useClubQuery<{ transfers: Transfer[] }>('/transfers');
  const waiting = query.data?.transfers.some((t) => !t.suggestion) ?? false;
  const { reload } = query;
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState('');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  const add = () => { setDone(''); setAdding(true); };
  const saved = (text: string) => { setDone(text); reload(); };
  return (
    <>
      <PageHeader title="Transferencias" back={{ to: '/club', label: 'El club' }} actions={<button type="button" onClick={add}>Cargar transferencias</button>}>
        <p>Te sugerimos de quién es cada una. No se aplica nada hasta que lo confirmes.</p>
      </PageHeader>
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ transfers }) => transfers.length === 0 ? (
          <Empty title="No hay transferencias por identificar" actions={<button type="button" className="secondary" onClick={add}>Cargar del home banking</button>}>
            Copiá los movimientos del banco y te ayudamos a encontrar a qué socio corresponde cada uno.
          </Empty>
        ) : <ul className="plain">{transfers.map((t) => <TransferItem key={t.id} transfer={t} saved={saved} />)}</ul>}
      </Loaded>
      {adding && (
        <Dialog title="Cargar transferencias" onClose={() => setAdding(false)}>
          <AddTransfers saved={(text) => { setAdding(false); saved(text); }} />
        </Dialog>
      )}
    </>
  );
}

function TransferItem({ transfer: t, saved }: { transfer: Transfer; saved: (text: string) => void }) {
  const { api } = useClub();
  const s = t.suggestion;
  const [picked, setPicked] = useState<string | null>(null);
  const [other, setOther] = useState<{ id: string; name: string } | null>(null);
  const [remember, setRemember] = useState(true);
  const { run, busy, error } = useAction();
  const accountId = picked ?? s?.accountId ?? null;
  const options = [...(s?.candidates ?? []).map((c) => ({ id: c.accountId, name: c.name, detail: c.exactDebt ? 'Debe exactamente ese importe' : `Debe ${pesos(c.debtCents)}` })),
    ...(other ? [{ ...other, detail: 'La elegiste vos' }] : [])];
  const chosen = options.find((o) => o.id === accountId);
  const send = (action: string, text: string, body?: unknown) => void run(async () => {
    await api(`/transfers/${t.id}/${action}`, { method: 'POST', body: body ?? {} });
    saved(text);
  });
  return (
    <li className="sheet transfer">
      <div className="bank">
        <Money cents={t.amountCents} big />
        <strong>{t.description}</strong>
        <small>Llegó el {day(t.occurredOn)}</small>
      </div>
      {!s ? <p className="muted" role="status">Buscando de quién es…</p> : (
        <div className="form">
          <p>{s.reason}{s.source === 'ai' && <small>Lo sugiere la IA, con confianza {s.confidence === 'high' ? 'alta' : 'media'}. Revisalo antes de confirmar.</small>}</p>
          {options.length > 0 && (
            <fieldset>
              <legend>¿De quién es?</legend>
              {options.map((o) => (
                <label key={o.id} className="option">
                  <input type="radio" name={t.id} checked={accountId === o.id} onChange={() => setPicked(o.id)} />
                  <span>{o.name}<small>{o.detail}</small></span>
                </label>
              ))}
            </fieldset>
          )}
          <AccountPicker label={options.length > 0 ? 'Buscar otra cuenta' : 'Buscar la cuenta'} onPick={(a) => { setOther(options.some((o) => o.id === a.id) ? null : a); setPicked(a.id); }} />
          <label className="choice"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Recordar esta descripción para la próxima</span></label>
          <Notice>{error}</Notice>
          <div className="row">
            <button type="button" disabled={busy || !accountId} onClick={() => send('confirm', `Se registraron ${pesos(t.amountCents)}${chosen ? ` en la cuenta de ${chosen.name}` : ''}.`, { accountId, remember })}>
              {chosen ? `Registrar en ${chosen.name}` : 'Elegí una cuenta'}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={() => send('discard', `Se descartó la transferencia de ${pesos(t.amountCents)}: no es de un socio.`)}>No es de un socio</button>
          </div>
        </div>
      )}
    </li>
  );
}

function AccountPicker({ label, onPick }: { label: string; onPick: (account: { id: string; name: string }) => void }) {
  const [search, setSearch] = useState('');
  const term = useDeferredValue(search.trim());
  const query = useClubQuery<{ accounts: AccountRow[] }>(term.length >= 2 ? `/accounts?limit=6&search=${encodeURIComponent(term)}` : null);
  return (
    <div>
      <Field label={label}><input type="search" placeholder="Nombre, apellido o DNI" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      <Notice>{query.error}</Notice>
      {query.data && (
        <div className="results">
          {query.data.accounts.length === 0 && <span className="muted" role="status">Sin resultados.</span>}
          {query.data.accounts.map((a) => (
            <button key={a.id} type="button" className="secondary" onClick={() => { onPick({ id: a.id, name: a.name }); setSearch(''); }}>{a.name}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function AddTransfers({ saved }: { saved: (text: string) => void }) {
  const { api } = useClub();
  const [text, setText] = useState('');
  const { run, busy, error } = useAction();
  const { transfers, invalidLines } = parseTransfers(text);
  const count = `${transfers.length} ${transfers.length === 1 ? 'transferencia' : 'transferencias'}`;
  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      void run(async () => {
        const r = await api<{ createdCount: number; skippedCount: number }>('/transfers', { method: 'POST', body: { transfers } });
        saved(`Transferencias cargadas: ${r.createdCount}.${r.skippedCount > 0 ? ` Ya estaban: ${r.skippedCount}.` : ''}`);
      });
    }}>
      <p>Pegá las columnas desde Excel, o escribí una por línea con este orden: <strong>fecha; descripción; importe; número de operación</strong>.</p>
      <Field label="Movimientos" hint="El número de operación es opcional. Si lo ponés, cargar dos veces el mismo resumen no duplica.">
        <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={'05/08/2026; TRANSF DE J PEREZ; 15.000,00; 0012345'} />
      </Field>
      {transfers.length > 0 && <p role="status">Se entienden <strong>{count}</strong> por <Money cents={transfers.reduce((sum, t) => sum + t.amountCents, 0)} strong />.</p>}
      {invalidLines.length > 0 && <Notice kind="info">No se entiende la línea {invalidLines.slice(0, 10).join(', ')}. No se va a cargar.</Notice>}
      {transfers.length > 200 && <Notice>Se pueden cargar hasta 200 por vez.</Notice>}
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy || transfers.length === 0 || transfers.length > 200}>{busy ? 'Cargando…' : transfers.length > 0 ? `Cargar ${count}` : 'Cargar transferencias'}</button></div>
    </form>
  );
}
