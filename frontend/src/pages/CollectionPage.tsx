import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Empty, PageHeader } from '../shared/components/layout';
import { Loaded, Money, Notice } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, CollectionMessage } from '../shared/types/api';
import { saveFile } from '../shared/utils/download';
import { day } from '../shared/utils/format';

export function CollectionPage() {
  const { api, raw } = useClub();
  const query = useClubQuery<{ total: number; accounts: AccountRow[] }>('/accounts?status=IN_ARREARS&limit=200');
  const [messages, setMessages] = useState<Map<string, CollectionMessage> | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const mark = (id: string) => setSent(new Set([...sent, id]));
  const example = messages?.values().next().value;
  return (
    <>
      <PageHeader title="Cobranza"><p>Quiénes tienen cuotas vencidas, de mayor a menor deuda.</p></PageHeader>
      <Loaded query={query}>
        {({ total, accounts }) => total === 0 ? <Empty title="Nadie tiene cuotas vencidas">Cuando una cuota pase su vencimiento sin pagarse, la cuenta aparece acá.</Empty> : (
          <>
            <section className="sheet" style={{ marginBottom: 'var(--e4)' }}>
              <div className="line">
                <div>
                  <h2>{total} {total === 1 ? 'cuenta debe' : 'cuentas deben'} <Money cents={accounts.reduce((sum, a) => sum + a.overdueCents, 0)} /></h2>
                  {total > accounts.length && <p className="muted">Se muestran y suman las {accounts.length} de mayor deuda.</p>}
                  {messages ? <p role="status">Cada botón abre WhatsApp con el mensaje escrito y vos lo mandás. Ya abriste <strong>{sent.size} de {messages.size}</strong>.</p>
                    : <p className="muted">Preparamos un mensaje para cada una, con el detalle y el link de pago.</p>}
                </div>
                <div className="row">
                  {!messages && (
                    <button type="button" disabled={busy} onClick={() => void run(async () => {
                      const result = await api<{ messages: CollectionMessage[] }>('/collection-messages', { method: 'POST', body: { accountIds: accounts.map((a) => a.id) } });
                      setMessages(new Map(result.messages.map((m) => [m.accountId, m])));
                    })}>{busy ? 'Preparando…' : 'Preparar mensajes de WhatsApp'}</button>
                  )}
                  <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () =>
                    saveFile(await (await raw('/accounts/export.csv?status=IN_ARREARS')).blob(), 'deudores.csv'))}>Exportar (CSV)</button>
                </div>
              </div>
              {example && <details><summary>Ver cómo queda el mensaje</summary><p className="quote">{example.message}</p></details>}
              <Notice>{error}</Notice>
            </section>
            <ul className="rows">
              {accounts.map((a) => {
                const message = messages?.get(a.id);
                return (
                  <li key={a.id} className={messages ? 'debtor' : 'debtor short'}>
                    <div><Link to={`/cuentas/${a.id}`}><strong>{a.name}</strong></Link>{a.oldestDueDate && <small>Debe desde el {day(a.oldestDueDate)}</small>}</div>
                    <Money cents={a.overdueCents} strong />
                    {messages && (
                      <div>
                        {message?.whatsappUrl ? (
                          <a className={sent.has(a.id) ? 'button secondary' : 'button'} href={message.whatsappUrl} target="_blank" rel="noreferrer" onClick={() => mark(a.id)}>
                            {sent.has(a.id) ? 'Abrir de nuevo' : 'Abrir WhatsApp'}<span className="sr"> para {a.name}</span>
                          </a>
                        ) : message && (
                          <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(message.message).then(() => mark(a.id))}>
                            {sent.has(a.id) ? 'Copiado' : 'Sin teléfono: copiar'}<span className="sr"> mensaje para {a.name}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Loaded>
    </>
  );
}
