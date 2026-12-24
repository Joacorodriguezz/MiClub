import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useClub, useClubQuery } from '../features/auth/AuthContext';
import { Loaded, Money, Notice, Table } from '../shared/components/ui';
import { useAction } from '../shared/hooks/useQuery';
import type { AccountRow, CollectionMessage } from '../shared/types/api';
import { day } from '../shared/utils/format';
import { saveFile } from '../shared/utils/download';

export function CollectionPage() {
  const { api, raw } = useClub();
  const query = useClubQuery<{ total: number; accounts: AccountRow[] }>('/accounts?status=IN_ARREARS&limit=200');
  const [messages, setMessages] = useState<Map<string, CollectionMessage> | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const { run, busy, error } = useAction();
  const mark = (id: string) => setSent(new Set([...sent, id]));
  return (
    <>
      <h1>Cobranza</h1>
      <Loaded query={query}>
        {({ total, accounts }) => total === 0 ? <p className="empty">Nadie tiene cuotas vencidas.</p> : (
          <>
            <p>{total} cuentas en mora{total > accounts.length && `. Se muestran las ${accounts.length} de mayor deuda vencida`}.</p>
            <div className="row">
              {!messages && (
                <button type="button" disabled={busy} onClick={() => void run(async () => {
                  const result = await api<{ messages: CollectionMessage[] }>('/collection-messages', { method: 'POST', body: { accountIds: accounts.map((a) => a.id) } });
                  setMessages(new Map(result.messages.map((m) => [m.accountId, m])));
                })}>Preparar mensajes de WhatsApp</button>
              )}
              <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () =>
                saveFile(await (await raw('/accounts/export.csv?status=IN_ARREARS')).blob(), 'deudores.csv'))}>Exportar deudores (CSV)</button>
            </div>
            <Notice>{error}</Notice>
            {messages && <p className="muted">Cada botón abre WhatsApp con el mensaje escrito. Lo mandás vos, uno por uno.</p>}
            <Table caption="Cuentas en mora" head={['Cuenta', 'Debe desde', { label: 'Vencido', money: true }, ...(messages ? ['Mensaje'] : [])]}>
              {accounts.map((a) => {
                const message = messages?.get(a.id);
                return (
                  <tr key={a.id}>
                    <th scope="row"><Link to={`/cuentas/${a.id}`}>{a.name}</Link></th>
                    <td>{a.oldestDueDate && day(a.oldestDueDate)}</td>
                    <td className="num"><Money cents={a.overdueCents} /></td>
                    {messages && (
                      <td>
                        {message?.whatsappUrl ? (
                          <a href={message.whatsappUrl} target="_blank" rel="noreferrer" onClick={() => mark(a.id)}>{sent.has(a.id) ? 'Abierto · abrir de nuevo' : 'Abrir WhatsApp'}</a>
                        ) : message && (
                          <button type="button" className="link" onClick={() => void navigator.clipboard.writeText(message.message).then(() => mark(a.id))}>
                            {sent.has(a.id) ? 'Copiado' : 'Sin teléfono: copiar mensaje'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </Table>
          </>
        )}
      </Loaded>
    </>
  );
}
