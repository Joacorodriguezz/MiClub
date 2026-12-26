import { Link, useParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { BackIcon } from '../shared/components/icons';
import { Crest, Loaded, Money, Notice } from '../shared/components/ui';
import type { Receipt } from '../shared/types/api';
import { METHODS, moment } from '../shared/utils/format';

export function ReceiptPage() {
  const { id = '' } = useParams();
  const query = useClubQuery<Receipt>(`/payments/${id}/receipt`);
  return (
    <Loaded query={query}>
      {(r) => (
        <>
          <div className="no-print receipt-actions">
            <Link className="back" to={`/cuentas/${r.accountId}`}><BackIcon size={18} />{r.accountName}</Link>
            <button type="button" onClick={() => window.print()}>Imprimir o guardar en PDF</button>
          </div>
          <article className="receipt">
            <header>
              <Crest name={r.organizationName} size={52} />
              <div><h1>{r.organizationName}</h1><p>Constancia de pago</p></div>
            </header>
            <div>
              {r.reversal && <Notice>Este pago fue revertido: {r.reversal.reason}</Notice>}
              <div className="top-line">
                <Money cents={r.amountCents} big />
                <span className={r.reversal ? 'stamp bad' : 'stamp'}>{r.reversal ? 'Revertido' : 'Pagado'}</span>
              </div>
            </div>
            <div>
              <dl className="data">
                <dt>Cuenta</dt><dd><strong>{r.accountName}</strong></dd>
                <dt>Fecha</dt><dd>{moment(r.paidAt)}</dd>
                <dt>Medio</dt><dd>{METHODS[r.method]}</dd>
                {r.externalReference && <><dt>Comprobante</dt><dd>{r.externalReference}</dd></>}
              </dl>
            </div>
            {r.applied.length > 0 && !r.reversal && (
              <div>
                <h2>Se aplicó a</h2>
                <dl className="sum applied">{r.applied.map((a, i) => <div key={i}><dt>{a.concept}</dt><dd><Money cents={a.amountCents} /></dd></div>)}</dl>
              </div>
            )}
            <div><small>Documento no válido como factura. Identificador: {r.id}</small></div>
          </article>
        </>
      )}
    </Loaded>
  );
}
