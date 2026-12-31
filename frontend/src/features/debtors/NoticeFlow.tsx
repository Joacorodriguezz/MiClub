import { useEffect, useRef, useState } from 'react';
import { useClub } from '../auth/AuthContext';
import { Dialog } from '../../shared/components/Dialog';
import { Loading, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { CollectionMessage, NoticeChannel } from '../../shared/types/api';
import { plural } from '../../shared/utils/format';

const BATCH = 100;

/**
 * Avisar por WhatsApp, de a una familia. MiClub escribe el mensaje y lo manda la persona desde su teléfono: por eso
 * el aviso se registra recién al abrir WhatsApp, y no al preparar los mensajes.
 */
export function NoticeFlow({ accountIds, onClose, onNoticed }: { accountIds: string[]; onClose: () => void; onNoticed: () => void }) {
  const { api } = useClub();
  const [messages, setMessages] = useState<CollectionMessage[] | null>(null);
  const [at, setAt] = useState(0);
  const [noticed, setNoticed] = useState(0);
  const [copied, setCopied] = useState(false);
  const { run, busy, error } = useAction();
  const saving = useAction();
  // Una clave por familia: reintentar no deja el aviso dos veces.
  const keys = useRef(new Map<string, string>());
  const failed = useRef<{ accountId: string; channel: NoticeChannel } | null>(null);
  const many = accountIds.length > 1;

  const prepare = () => void run(async () => {
    const all: CollectionMessage[] = [];
    for (let i = 0; i < accountIds.length; i += BATCH) {
      all.push(...(await api<{ messages: CollectionMessage[] }>('/collection-messages', { method: 'POST', body: { accountIds: accountIds.slice(i, i + BATCH) } })).messages);
    }
    // Primero las que tienen teléfono: son las que se resuelven con un toque.
    setMessages(all.sort((a, b) => Number(!a.whatsappUrl) - Number(!b.whatsappUrl)));
  });
  // Con una sola familia no hay nada que decidir antes de ver el mensaje.
  useEffect(() => { if (!many) prepare(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- una vez, al abrir

  const next = () => { setCopied(false); setAt((n) => n + 1); };
  const record = async (accountId: string, channel: NoticeChannel) => {
    const requestId = keys.current.get(accountId) ?? crypto.randomUUID();
    keys.current.set(accountId, requestId);
    failed.current = { accountId, channel };
    const ok = await saving.run(() => api(`/accounts/${accountId}/notices`, { method: 'POST', body: { channel, requestId } }));
    if (!ok) return;
    failed.current = null;
    setNoticed((n) => n + 1);
    onNoticed();
    next();
  };

  const message = messages?.[at];
  const title = !messages ? many ? `Avisar a ${plural(accountIds.length, 'familia', 'familias')}` : 'Preparando el mensaje' : message ? message.accountName : 'Listo';
  return (
    <Dialog title={title} onClose={onClose}>
      {!messages && many && (
        <>
          <p>MiClub escribe un mensaje para cada familia, con lo que debe y el link para pagar. Vos los mandás de a uno desde tu WhatsApp.</p>
          <Notice>{error}</Notice>
          <div className="dialog-actions"><button type="button" disabled={busy} onClick={prepare}>{busy ? 'Preparando…' : `Preparar ${plural(accountIds.length, 'mensaje', 'mensajes')}`}</button></div>
        </>
      )}
      {!messages && !many && (error ? <Notice>{error} <button type="button" className="link" onClick={prepare}>Reintentar</button></Notice> : <Loading label="Preparando el mensaje…" />)}
      {message && (
        <>
          {many && <p className="num" role="status">{at + 1} de {messages.length}</p>}
          <p className="quote">{message.message}</p>
          {!message.link && <Notice kind="info">El mensaje va sin link: el cobro online no está configurado.</Notice>}
          {!message.whatsappUrl && <Notice kind="info">Falta un teléfono con código de área. Podés copiar el mensaje y mandarlo por otro lado.</Notice>}
          {saving.error && (
            <Notice>El aviso no quedó anotado. {saving.error} <button type="button" className="link" disabled={saving.busy}
              onClick={() => failed.current && void record(failed.current.accountId, failed.current.channel)}>Anotarlo de nuevo</button></Notice>
          )}
          <div className="dialog-actions">
            {many && <button type="button" className="secondary" disabled={saving.busy} onClick={() => { saving.setError(''); next(); }}>Saltear</button>}
            {message.whatsappUrl ? (
              <a className="button" href={message.whatsappUrl} target="_blank" rel="noreferrer" onClick={() => void record(message.accountId, 'WHATSAPP')}>Abrir WhatsApp</a>
            ) : copied ? (
              <button type="button" disabled={saving.busy} onClick={() => void record(message.accountId, 'OTHER')}>Ya se lo mandé</button>
            ) : (
              <button type="button" onClick={() => void navigator.clipboard.writeText(message.message).then(() => setCopied(true))}>Copiar mensaje</button>
            )}
          </div>
        </>
      )}
      {messages && !message && (
        <>
          <p role="status">{noticed === 0 ? 'No se avisó a nadie.' : many ? `Quedó anotado el aviso a ${plural(noticed, 'familia', 'familias')}.` : 'Quedó anotado el aviso.'}</p>
          <div className="dialog-actions"><button type="button" onClick={onClose}>Cerrar</button></div>
        </>
      )}
    </Dialog>
  );
}
