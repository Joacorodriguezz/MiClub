import { useState } from 'react';
import { Notice } from '../../shared/components/ui';

/**
 * El link de una invitación, para copiar y mandar. Solo lo ve quien invitó. En producción,
 * cuando el mail lo manda un servicio real, no hay link que mostrar y esto no aparece.
 */
export function InviteLink({ link, label = 'Link de la invitación' }: { link: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="sheet invite-link">
      <label className="field">
        <span>{label}</span>
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label={label} />
        <small>Sirve una sola vez y vence en 7 días. Mandáselo solo a esa persona.</small>
      </label>
      <button type="button" className="secondary" onClick={() => {
        void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => setCopied(false));
      }}>Copiar link</button>
      <Notice kind="ok">{copied ? 'Link copiado.' : ''}</Notice>
    </div>
  );
}
