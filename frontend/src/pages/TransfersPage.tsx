import { useDeferredValue, useEffect, useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Field, Loaded, Money, Notice, Section } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, Transfer } from '../shared/types/api';
import { day, parseTransfers, pesos } from '../shared/utils/format';

export function TransfersPage() {
  const query = useClubQuery<{ transfers: Transfer[] }>('/transfers');
  const waiting = query.data?.transfers.some((t) => !t.suggestion) ?? false;
  const { reload } = query;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  return (
    <>
      <h1>Transferencias</h1>
      <p className="muted">Te sugerimos de quién es cada una. No se aplica nada hasta que lo confirmes.</p>
      <Loaded query={query}>
        {({ transfers }) => transfers.length === 0 ? <p className="empty">No hay transferencias por identificar.</p> : (
          <ul className="list">{transfers.map((t) => <TransferItem key={t.id} transfer={t} saved={reload} />)}</ul>
        )}
      </Loaded>
      <AddTransfers saved={reload} />
    </>
  );
}

function TransferItem({ transfer: t, saved }: { transfer: Transfer; saved: () => void }) {
  const { api } = useClub();
  const s = t.suggestion;
  const [picked, setPicked] = useState<string | null>(null);
  const [other, setOther] = useState<{ id: string; name: string } | null>(null);
  const [remember, setRemember] = useState(true);
  const { run, busy, error } = useAction();
  const accountId = picked ?? s?.accountId ?? null;
  const options = [...(s?.candidates ?? []).map((c) => ({ id: c.accountId, name: c.name, detail: c.exactDebt ? 'debe exactamente ese importe' : `debe ${pesos(c.debtCents)}` })),
    ...(other ? [{ ...other, detail: 'elegida a mano' }] : [])];
  const send = (action: string, body?: unknown) => void run(async () => {
    await api(`/transfers/${t.id}/${action}`, { method: 'POST', body: body ?? {} });
    saved();
  });
  return (
    <li>
      <div className="row between">
        <div><strong>{t.description}</strong><small>{day(t.occurredOn)}</small></div>
        <Money cents={t.amountCents} strong />
      </div>
      {!s ? <p className="muted" role="status">Buscando de quién es…</p> : (
        <>
          <p>{s.reason}{s.source === 'ai' && <span className="muted"> (sugerencia de la IA, confianza {s.confidence === 'high' ? 'alta' : 'media'})</span>}</p>
          <fieldset>
            <legend className="sr">Cuenta de la transferencia</legend>
            {options.map((o) => (
              <label key={o.id} className="choice">
                <input type="radio" name={t.id} checked={accountId === o.id} onChange={() => setPicked(o.id)} />
                <span>{o.name} <small>{o.detail}</small></span>
              </label>
            ))}
          </fieldset>
          <AccountPicker onPick={(a) => { setOther(options.some((o) => o.id === a.id) ? null : a); setPicked(a.id); }} />
          <label className="choice"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Recordar esta descripción para la próxima</span></label>
          <Notice>{error}</Notice>
          <div className="row">
            <button type="button" disabled={busy || !accountId} onClick={() => send('confirm', { accountId, remember })}>Confirmar pago</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => send('discard')}>No es de un socio</button>
          </div>
        </>
      )}
    </li>
  );
}

function AccountPicker({ onPick }: { onPick: (account: { id: string; name: string }) => void }) {
  const [search, setSearch] = useState('');
  const term = useDeferredValue(search.trim());
  const query = useClubQuery<{ accounts: AccountRow[] }>(term.length >= 2 ? `/accounts?limit=6&search=${encodeURIComponent(term)}` : null);
  return (
    <div>
      <Field label="Buscar otra cuenta"><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      {query.data && (
        <p className="row">
          {query.data.accounts.length === 0 && <span className="muted">Sin resultados.</span>}
          {query.data.accounts.map((a) => (
            <button key={a.id} type="button" className="secondary" onClick={() => { onPick({ id: a.id, name: a.name }); setSearch(''); }}>{a.name}</button>
          ))}
        </p>
      )}
    </div>
  );
}

function AddTransfers({ saved }: { saved: () => void }) {
  const { api } = useClub();
  const [text, setText] = useState('');
  const [result, setResult] = useState('');
  const { run, busy, error } = useAction();
  const { transfers, invalidLines } = parseTransfers(text);
  return (
    <Section title="Cargar transferencias">
      <form className="card form" onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const r = await api<{ createdCount: number; skippedCount: number }>('/transfers', { method: 'POST', body: { transfers } });
          setResult(`Se cargaron ${r.createdCount}.${r.skippedCount > 0 ? ` ${r.skippedCount} ya estaban.` : ''}`);
          setText('');
          saved();
        });
      }}>
        <Field label="Una por línea: fecha; descripción; importe; número de operación"
          hint="Podés pegar las columnas desde Excel. Con el número de operación, cargar dos veces el mismo resumen no duplica.">
          <textarea rows={5} value={text} onChange={(e) => { setText(e.target.value); setResult(''); }}
            placeholder={'05/08/2026; TRANSF DE J PEREZ; 15.000,00; 0012345'} />
        </Field>
        {invalidLines.length > 0 && <Notice kind="info">No se entiende la línea {invalidLines.slice(0, 10).join(', ')}. No se va a cargar.</Notice>}
        <Notice>{error}</Notice>
        <Notice kind="ok">{result}</Notice>
        <button disabled={busy || transfers.length === 0 || transfers.length > 200}>Cargar {transfers.length || ''}</button>
        {transfers.length > 200 && <Notice>Se pueden cargar hasta 200 por vez.</Notice>}
      </form>
    </Section>
  );
}
