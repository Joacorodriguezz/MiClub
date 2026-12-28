import { Money, Notice } from '../../shared/components/ui';
import type { Receipt } from '../../shared/types/api';
import { moment, paidThrough } from '../../shared/utils/format';

/** Recibo de pago: la misma hoja para el club y para el socio, lista para imprimir o guardar en PDF. */
export function ReceiptView({ receipt: r, nested }: { receipt: Omit<Receipt, 'accountId'>; /** Debajo del título de otra pantalla. */ nested?: boolean }) {
  const Title = nested ? 'h2' : 'h1';
  return (
    <>
      <article className="receipt">
        <header><Title>{r.organizationName}</Title><p>Recibo de pago</p></header>
        {r.reversal && <Notice>Este pago se revirtió: {r.reversal.reason}</Notice>}
        <div className={r.reversal ? 'paid reverted' : 'paid'}><Money cents={r.amountCents} big /></div>
        <dl>
          <div><dt>Cuenta</dt><dd>{r.accountName}</dd></div>
          <div><dt>Fecha</dt><dd>{moment(r.paidAt)}</dd></div>
          <div><dt>Medio</dt><dd>{paidThrough(r)}</dd></div>
          {r.externalReference && <div><dt>Comprobante</dt><dd>{r.externalReference}</dd></div>}
        </dl>
        {(r.applied.length > 0 || r.creditCents > 0) && !r.reversal && (
          <><h2>Se aplicó a</h2><dl>
            {r.applied.map((a, i) => <div key={i}><dt>{a.concept}</dt><dd><Money cents={a.amountCents} /></dd></div>)}
            {r.creditCents > 0 && <div><dt>A favor para la próxima cuota</dt><dd><Money cents={r.creditCents} /></dd></div>}
          </dl></>
        )}
        <small>Documento no válido como factura. Identificador: {r.id}</small>
      </article>
      <p className="no-print receipt-actions"><button type="button" className={nested ? 'secondary' : undefined} onClick={() => window.print()}>Imprimir o guardar en PDF</button></p>
    </>
  );
}
