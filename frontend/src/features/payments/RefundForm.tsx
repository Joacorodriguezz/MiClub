import type { FormEvent } from 'react';
import { Field, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { pesos } from '../../shared/utils/format';
import { useClub } from '../auth/AuthContext';

/** Anota que el club devolvió un pago hecho por la app. La plata la devuelve el club desde su medio de cobro. */
export function RefundForm({ accountId, payment, providerName, repeated = false, status = 'APPROVED', saved, failed }: {
  accountId: string; payment: { id: string; amountCents: number }; providerName: string;
  /** Hay otro pago del mismo cobro: la cuota sigue paga con ese. */ repeated?: boolean;
  /** Lo que informó el medio de cobro. Null: no se sabe si fue un pago o una devolución. */ status?: 'APPROVED' | 'REVERSED' | null;
  saved: (message: string) => void;
  /** El servidor no la aceptó: lo que se ve puede estar viejo. */ failed?: () => void;
}) {
  const { api } = useClub();
  const { run, busy, error } = useAction();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get('reason');
    void run(async () => {
      try {
        await api(`/accounts/${accountId}/payments/${payment.id}/refund`, { method: 'POST', body: { reason, ...(repeated && { repeated }) } });
      } catch (e) {
        failed?.();
        throw e;
      }
      saved(`Se registró la devolución de ${pesos(payment.amountCents)}.`);
    });
  }
  return (
    <form className="form" onSubmit={submit}>
      <p><b>MiClub no mueve la plata.</b> {status === 'REVERSED' ? `${providerName} informó que este pago ya se devolvió.`
        : status === null ? `No sabemos si ${providerName} avisó de un pago o de una devolución. Fijate ahí que la plata se haya devuelto antes de registrarla.`
        : `Primero devolvela desde ${providerName} y después registrala acá.`}</p>
      <p>{repeated ? 'Este pago deja de contar. El otro pago del mismo cobro sigue en pie.' : 'Lo que cubría este pago vuelve a quedar pendiente.'} El pago queda en la historia.</p>
      <Field label="Por qué se devuelve"><input name="reason" required maxLength={1000} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button className="danger" disabled={busy}>{busy ? 'Registrando…' : `Registrar devolución de ${pesos(payment.amountCents)}`}</button></div>
    </form>
  );
}
