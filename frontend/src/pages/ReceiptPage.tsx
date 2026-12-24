import { Link, useParams } from 'react-router-dom';
import { useClubQuery } from '../features/auth/AuthContext';
import { Loaded, Money, Notice } from '../shared/components/ui';
import type { Receipt } from '../shared/types/api';
import { METHODS, moment } from '../shared/utils/format';

export function ReceiptPage() {
  const { id = '' } = useParams();
  const query = useClubQuery<Receipt>(`/payments/${id}/receipt`);
  return (
    <Loaded query={query}>
      {(r) => (
        <>
          <p className="no-print row between">
            <Link to={`/cuentas/${r.accountId}`}>← {r.accountName}</Link>
            <button type="button" onClick={() => window.print()}>Imprimir o guardar en PDF</button>
          </p>
          <article className="card receipt">
            <h1>{r.organizationName}</h1>
            <p>Constancia de pago</p>
            {r.reversal && <Notice>Este pago fue revertido: {r.reversal.reason}</Notice>}
            <p><Money cents={r.amountCents} strong /></p>
            <dl>
              <dt>Cuenta</dt><dd>{r.accountName}</dd>
              <dt>Fecha</dt><dd>{moment(r.paidAt)}</dd>
              <dt>Medio</dt><dd>{METHODS[r.method]}</dd>
              {r.externalReference && <><dt>Comprobante</dt><dd>{r.externalReference}</dd></>}
              <dt>Identificador</dt><dd>{r.id}</dd>
            </dl>
            {r.applied.length > 0 && !r.reversal && (
              <><h2>Se aplicó a</h2><ul className="plain">{r.applied.map((a, i) => <li key={i}>{a.concept}: <Money cents={a.amountCents} /></li>)}</ul></>
            )}
            <p className="muted">Documento no válido como factura.</p>
          </article>
        </>
      )}
    </Loaded>
  );
}
