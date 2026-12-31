import { useDeferredValue, useEffect, useState } from 'react';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { AdvanceDetails, AdvancePicker, AdvanceUnavailable } from '../features/payments/AdvancePicker';
import { balanceOf, fromOptions, slotsOf, totalOf } from '../features/payments/advances';
import { dniEndingOf, whoIs } from '../features/payments/sameName';
import { Dialog } from '../shared/components/Dialog';
import { Done, Empty, MORE, PageHeader } from '../shared/components/layout';
import { Field, Loaded, Money, Notice, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, AdvanceOptions, Statement, Transfer } from '../shared/types/api';
import { day, parseTransfers, pesos, plural, shortDay } from '../shared/utils/format';
import { Link } from 'react-router-dom';
import { useAccess } from '../features/permissions/AccessContext';

export function TransfersPage() {
  const query = useClubQuery<{ transfers: Transfer[] }>('/transfers');
  const { transfersEnabled, can } = useAccess();
  const waiting = query.data?.transfers.some((t) => !t.suggestion) ?? false;
  const { reload } = query;
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<Transfer | null>(null);
  const [done, setDone] = useState('');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  const add = () => { setDone(''); setAdding(true); };
  const saved = (text: string) => { setOpened(null); setDone(text); reload(); };
  const list = query.data?.transfers ?? [];
  if (query.data && !transfersEnabled && list.length === 0) {
    return (
      <>
        <PageHeader title="Transferencias" back={MORE} />
        <Empty title="La carga de transferencias está apagada">
          {can('pricing.manage') ? <>Podés prenderla en <Link to="/club/reglas">Reglas de cobro</Link>.</> : 'Pedile a alguien con permiso para cambiar las reglas que la prenda en Configuración.'}
        </Empty>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Transferencias" back={MORE} actions={transfersEnabled ? <button type="button" onClick={add}>Cargar transferencias</button> : undefined}>
        {list.length > 0 && <p>{plural(list.length, 'transferencia', 'transferencias')} por {pesos(list.reduce((sum, t) => sum + t.amountCents, 0))} sin identificar. No se registra nada hasta que digas de quién es cada una.</p>}
      </PageHeader>
      {!transfersEnabled && <Notice kind="info">La carga está apagada. Podés resolver las transferencias que quedaron pendientes.</Notice>}
      <Done>{done}</Done>
      <Loaded query={query}>
        {({ transfers }) => transfers.length === 0 ? (
          <Empty title="No hay transferencias por identificar" actions={<button type="button" className="secondary" onClick={add}>Cargar del home banking</button>}>
            Copiá los movimientos del banco y te ayudamos a encontrar a qué socio corresponde cada uno.
          </Empty>
        ) : (
          <Table stack caption="Transferencias sin identificar" head={['Descripción del banco', 'Llegó', 'Parece ser de', { label: 'Importe', money: true }]}>
            {transfers.map((t) => (
              <tr key={t.id} className="row-link">
                <th scope="row" className="name"><button type="button" className="link open" onClick={() => { setDone(''); setOpened(t); }}>{t.description}</button></th>
                <td className="side">{shortDay(t.occurredOn)}</td>
                <td className="under">{guess(t)}</td>
                <td className="num main"><Money cents={t.amountCents} strong /></td>
              </tr>
            ))}
          </Table>
        )}
      </Loaded>
      {opened && (
        <Dialog title="¿De quién es?" onClose={() => setOpened(null)}>
          <Identify transfer={list.find((t) => t.id === opened.id) ?? opened} saved={saved} />
        </Dialog>
      )}
      {adding && (
        <Dialog title="Cargar transferencias" onClose={() => setAdding(false)}>
          <AddTransfers saved={(text) => { setAdding(false); saved(text); }} />
        </Dialog>
      )}
    </>
  );
}

/** A quién se la sugerimos, en un renglón. */
function guess({ suggestion: s }: Transfer) {
  if (!s) return 'Buscando de quién es…';
  const found = s.candidates.find((c) => c.accountId === s.accountId);
  if (found) return [found.name, found.sharedName && `(${[found.members.join(', '), whoIs(found)].filter(Boolean).join('. ')})`].filter(Boolean).join(' ');
  return s.candidates.length > 0 ? `${plural(s.candidates.length, 'posible', 'posibles')}, hay que elegir` : 'No encontramos de quién es';
}

function Identify({ transfer: t, saved }: { transfer: Transfer; saved: (text: string) => void }) {
  const { api } = useClub();
  const s = t.suggestion;
  const [picked, setPicked] = useState<string | null>(null);
  const [other, setOther] = useState<{ id: string; name: string; detail: string } | null>(null);
  const [remember, setRemember] = useState(true);
  const [months, setMonths] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const accountId = picked ?? s?.accountId ?? null;
  const choose = (id: string) => { setPicked(id); setMonths(new Set()); };
  const statement = useClubQuery<Statement>(accountId && `/accounts/${accountId}/statement`);
  const debtCents = statement.data?.totals.debtCents ?? null;
  const over = debtCents !== null && t.amountCents > debtCents;
  const advance = useClubQuery<AdvanceOptions>(over ? `/accounts/${accountId}/advance-options` : null);
  const items = advance.data ? fromOptions(advance.data) : [];
  const advanceCents = totalOf(items, months);
  const { excessCents, shortCents } = balanceOf({ amountCents: t.amountCents, debtCents: debtCents ?? t.amountCents, advanceCents });
  const options = [...(s?.candidates ?? []).map((c) => ({ id: c.accountId, name: c.name, detail: [c.members.join(', '), whoIs(c), c.exactDebt ? 'Debe exactamente ese importe' : c.debtCents > 0 ? `Debe ${pesos(c.debtCents)}` : 'No debe nada'].filter(Boolean).join('. ') })),
    ...(other ? [{ ...other, detail: ['La elegiste vos', other.detail].filter(Boolean).join('. ') }] : [])];
  const chosen = options.find((o) => o.id === accountId);
  const send = (action: string, text: string, body?: unknown) => void run(async () => {
    await api(`/transfers/${t.id}/${action}`, { method: 'POST', body: body ?? {} });
    saved(text);
  });
  return (
    <>
      <p><Money cents={t.amountCents} big /><br /><b>{t.description}</b><small>Llegó el {day(t.occurredOn)}</small></p>
        <div className="form">
          {/* La sugerencia ayuda, pero no hace falta esperarla: la cuenta se puede buscar siempre. */}
          {!s ? <p className="muted" role="status">Estamos buscando de quién es. Si ya lo sabés, elegí la cuenta.</p> : <p>{s.reason}{s.source === 'ai' && <small>Lo sugiere la IA, con confianza {s.confidence === 'high' ? 'alta' : 'media'}. Revisalo antes de confirmar.</small>}</p>}
          {options.length > 0 && (
            <fieldset>
              <legend className="sr">De quién es</legend>
              {options.map((o) => (
                <label key={o.id} className="option">
                  <input type="radio" name={t.id} checked={accountId === o.id} onChange={() => choose(o.id)} />
                  <span>{o.name}<small>{o.detail}</small></span>
                </label>
              ))}
            </fieldset>
          )}
          <AccountPicker label={options.length > 0 ? 'Buscar otra cuenta' : 'Buscar la cuenta'} onPick={(a) => { setOther(options.some((o) => o.id === a.id) ? null : a); choose(a.id); }} />
          <Notice>{statement.error}</Notice>
          {over && (
            <div>
              <Notice kind="info">{debtCents === 0 ? 'No debe nada.' : `Debe ${pesos(debtCents)}.`} Sobran {pesos(t.amountCents - debtCents)}: elegí qué cuotas adelanta, o dejalo para revisar.</Notice>
              <AdvanceUnavailable query={advance} />
              {items.some((i) => i.available) && advance.data && (
                <AdvanceDetails><AdvancePicker key={accountId} forClub items={items} chosen={months} frozen={advance.data.priceFrozen} disabled={busy} onChange={setMonths} /></AdvanceDetails>
              )}
              <dl className="sum" role="status">
                {advanceCents > 0 && <div><dt>Cuotas que adelanta</dt><dd><Money cents={advanceCents} /></dd></div>}
                <div><dt>{shortCents > 0 ? 'No alcanza: faltan' : 'Queda para revisar'}</dt><dd><Money cents={shortCents > 0 ? shortCents : excessCents} /></dd></div>
              </dl>
            </div>
          )}
          <label className="choice"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Recordar esta descripción para la próxima</span></label>
          <Notice>{error}</Notice>
          <div className="dialog-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => send('discard', `Se descartó la transferencia de ${pesos(t.amountCents)}: no es de un socio.`)}>No es de un socio</button>
            <button type="button" disabled={busy || !accountId || shortCents > 0 || statement.loading} onClick={() => send('confirm', `Se registraron ${pesos(t.amountCents)}${chosen ? ` en la cuenta de ${chosen.name}` : ''}.${excessCents > 0 ? ` Quedaron ${pesos(excessCents)} para revisar.` : ''}`, { accountId, remember, ...(advance.data && months.size > 0 && { advance: slotsOf(advance.data, months) }) })}>
              {chosen ? `Registrar en ${chosen.name}` : 'Elegí una cuenta'}
            </button>
          </div>
        </div>
    </>
  );
}

function AccountPicker({ label, onPick }: { label: string; onPick: (account: { id: string; name: string; detail: string }) => void }) {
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
          {query.data.accounts.map((a) => {
            const detail = [a.peopleNames, whoIs({ ...a, dniEnding: dniEndingOf(a.people) })].filter(Boolean).join('. ');
            return <button key={a.id} type="button" className="secondary" onClick={() => { onPick({ id: a.id, name: a.name, detail }); setSearch(''); }}><span>{a.name}<small>{detail}</small></span></button>;
          })}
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
