import { CopyButton } from '../../shared/components/CopyButton';
import type { TransferDetails } from '../../shared/types/api';

/** A dónde transferir, con cada dato listo para copiar. */
export function TransferData({ transfer: t }: { transfer: TransferDetails }) {
  // Los CVU, de billeteras virtuales, empiezan con tres ceros.
  const kind = t.cbu?.startsWith('000') ? 'CVU' : 'CBU';
  return (
    <div className="offline">
      <dl>
        {t.alias && <div><dt>Alias</dt><dd><span>{t.alias}</span><CopyButton value={t.alias} label="el alias" /></dd></div>}
        {t.cbu && <div><dt>{kind}</dt><dd><span>{t.cbu}</span><CopyButton value={t.cbu} label={`el ${kind}`} /></dd></div>}
        <div><dt>Titular</dt><dd>{t.holder}</dd></div>
      </dl>
      {t.notes && <p>{t.notes}</p>}
    </div>
  );
}

/** Pagar por fuera de la app: transferir a la cuenta del club, o en el club. Lo registra después una persona del club. */
export function OfflineWays({ transfer }: { transfer: TransferDetails | null }) {
  const later = 'Tu deuda se actualiza cuando el club registra el pago.';
  if (!transfer) return <p>Podés pagar en efectivo en el club. Si preferís transferir, pedile los datos al club. {later}</p>;
  return (
    <div className="offline">
      <h3>Por transferencia</h3>
      <TransferData transfer={transfer} />
      <h3>En el club</h3>
      <p>También podés pagar en efectivo en el club. {later}</p>
    </div>
  );
}
