import { Crest, Money, Notice } from '../../shared/components/ui';
import type { Receipt } from '../../shared/types/api';
import { METHODS, moment, today } from '../../shared/utils/format';

/** Constancia de pago: la misma hoja para el club y para el socio, lista para imprimir o guardar en PDF. */
export function ReceiptView({ receipt: r }: { receipt: Omit<Receipt, 'accountId'> }) {
  return (
    <>
      <article className="receipt">
        <header><Crest name={r.organizationName} /><div><h1>{r.organizationName}</h1><p>Constancia de pago</p></div></header>
        {r.reversal && <Notice>Este pago se revirtió: {r.reversal.reason}</Notice>}
        <div className={r.reversal ? 'paid reverted' : 'paid'}>
          <Money cents={r.amountCents} big />
          {!r.reversal && <i className="stamp" aria-hidden="true">{Number(today(new Date(r.paidAt)).slice(8))}</i>}
        </div>
        <dl>
          <div><dt>Cuenta</dt><dd>{r.accountName}</dd></div>
          <div><dt>Fecha</dt><dd>{moment(r.paidAt)}</dd></div>
          <div><dt>Medio</dt><dd>{METHODS[r.method]}</dd></div>
          {r.externalReference && <div><dt>Comprobante</dt><dd>{r.externalReference}</dd></div>}
        </dl>
        {r.applied.length > 0 && !r.reversal && (
          <><h2>Se aplicó a</h2><dl>{r.applied.map((a, i) => <div key={i}><dt>{a.concept}</dt><dd><Money cents={a.amountCents} /></dd></div>)}</dl></>
        )}
        <small>Documento no válido como factura. Identificador: {r.id}</small>
      </article>
      <p className="no-print receipt-actions"><button type="button" onClick={() => window.print()}>Imprimir o guardar en PDF</button></p>
    </>
  );
}
