import { Money, Notice } from '../../shared/components/ui';
import type { Receipt } from '../../shared/types/api';
import { capital, moment, paidThrough } from '../../shared/utils/format';
import { advancedLabel, waiting } from './advances';

/** Recibo de pago: la misma hoja para el club y para el socio, lista para imprimir o guardar en PDF. */
export function ReceiptView({ receipt: r, nested }: { receipt: Omit<Receipt, 'accountId'>; /** Debajo del título de otra pantalla. */ nested?: boolean }) {
  const advances = waiting(r.advances);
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
        {advances.length > 0 && !r.reversal && (
          <><h2>Cuotas adelantadas</h2><dl>
            {advances.map((a, i) => {
              const { month, fee } = advancedLabel(a);
              return <div key={i}><dt>{[month, fee].filter(Boolean).join(', ')}</dt><dd><Money cents={'heldCents' in a ? a.heldCents : a.amountCents} /></dd></div>;
            })}
          </dl>{advances.some((a) => a.priceFrozen) && <p>Si {advances.every((a) => a.priceFrozen) ? 'la cuota sube' : 'sube una cuota con precio congelado'}, no se cobra la diferencia.</p>}</>
        )}
        {r.bonuses.length > 0 && !r.reversal && (
          <><h2>Bonificado por pagar antes</h2><p>La cuota subió después de este pago. El club no cobra la diferencia.</p><dl>
            {r.bonuses.map((b, i) => <div key={i}><dt>{capital(b.concept)}</dt><dd><Money cents={b.amountCents} /></dd></div>)}
          </dl></>
        )}
        {r.refundedCents > 0 && !r.reversal && <p>De este pago se devolvieron <Money cents={r.refundedCents} strong />.</p>}
        <small>Documento no válido como factura. Identificador: {r.id}</small>
      </article>
      <p className="no-print receipt-actions"><button type="button" className={nested ? 'secondary' : undefined} onClick={() => window.print()}>Imprimir o guardar en PDF</button></p>
    </>
  );
}
