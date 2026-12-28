import { useEffect, useState, type ReactNode } from 'react';
import { Notice } from '../../shared/components/ui';
import type { PaymentResult } from '../../shared/types/api';
import type { Returned } from './checkout';
import { ReceiptView } from './ReceiptView';

/** Lo común es que se acredite en segundos: al principio se pregunta más seguido. */
const pollMs = (polls: number) => (polls < 10 ? 1500 : 5000);
/** Unos dos minutos preguntando. Después la página sigue sirviendo, con un botón para volver a mirar. */
const POLLS = 32;

/** Sin recibo no se sabe cuál es el suyo (hay más de un pago posible): se cuenta lo que pasó sin afirmar que sigue en pie. */
function paidMessage(receipt: PaymentResult['receipt']) {
  if (!receipt) return <><h1>Recibimos tu pago</h1><p>Su recibo está con los demás, en tu cuenta del club. Si después se devolvió, ahí también figura.</p></>;
  if (receipt.reversal) return <><h1>Este pago se devolvió</h1><p>Lo que habías pagado volvió a quedar pendiente. Abajo está el recibo, con el motivo.</p></>;
  return <><h1>Pago acreditado</h1><p>Este es tu recibo.</p></>;
}

/**
 * Cómo terminó un pago al volver del medio online: acreditado con su recibo, por confirmar, pendiente o rechazado.
 * `result` viene de la API y manda siempre; `returned` solo dice qué contar mientras tanto.
 */
export function PaymentReturn({ result, error, returned, reload, retry, leave, organizationName, accountName, children }: {
  result: PaymentResult | null; error?: string; returned: Returned; reload: () => void;
  /** Volver a elegir y pagar. */ retry: () => void; leave: () => void;
  organizationName: string; accountName: string;
  /** Qué hacer después de pagar. */ children?: ReactNode;
}) {
  const [polls, setPolls] = useState(0);
  const paid = result?.status === 'PAID';
  const waiting = !paid && polls < POLLS;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => { setPolls(polls + 1); reload(); }, pollMs(polls));
    return () => clearTimeout(timer);
  }, [waiting, polls, reload]);

  if (paid) {
    return (
      <div className="pay-result">
        <div role="status">{paidMessage(result.receipt)}</div>
        {children}
        {result.receipt && <ReceiptView receipt={{ ...result.receipt, organizationName, accountName }} nested />}
      </div>
    );
  }
  if (returned === 'rejected') {
    return (
      <div className="pay-result">
        <div role="alert"><h1>El pago fue rechazado</h1><p>No se cobró nada. Podés probar de nuevo, con la misma tarjeta o con otro medio.</p></div>
        <button type="button" className="wide" onClick={retry}>Reintentar el pago</button>
        <button type="button" className="secondary wide" onClick={leave}>Ahora no</button>
      </div>
    );
  }
  const pending = returned === 'pending';
  return (
    <div className="pay-result">
      <div role="status">
        <h1>{pending ? 'Tu pago está pendiente' : 'Estamos confirmando tu pago'}</h1>
        <p>{pending
          ? 'Todavía se está procesando. Si elegiste pagar en un local, se acredita después de que pagues ahí.'
          : waiting ? 'Suele tardar unos segundos. Esta pantalla se actualiza sola.' : 'Está tardando más de lo común.'}</p>
        <p>No hace falta que pagues de nuevo. Podés cerrar esta pantalla: cuando se acredite, tu deuda baja sola.</p>
      </div>
      <Notice>{error}</Notice>
      {!waiting && <button type="button" className="wide" onClick={() => { setPolls(0); reload(); }}>Volver a mirar</button>}
      <button type="button" className="secondary wide" onClick={leave}>{pending ? 'Ver mis cuotas' : 'No llegué a pagar'}</button>
    </div>
  );
}
