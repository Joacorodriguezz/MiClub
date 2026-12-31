import type { FormEvent, ReactNode } from 'react';
import { Field, Money, Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import type { Advance, LateFeeToReview, PaymentReviews } from '../../shared/types/api';
import { pesos } from '../../shared/utils/format';
import { useClub } from '../auth/AuthContext';
import { advancedLabel, reviewFacts } from './advances';

/** Explicación, motivo y botón: lo que comparten las decisiones sobre un pago. */
function ReasonForm({ label = 'Motivo', optional, action, send, children }: {
  label?: string; optional?: boolean; action: string; send: (reason: string) => Promise<void>; children: ReactNode;
}) {
  const { run, busy, error } = useAction();
  return (
    <form className="form" onSubmit={(event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const reason = String(new FormData(event.currentTarget).get('reason')).trim();
      void run(() => send(reason));
    }}>
      {children}
      <Field label={optional ? `${label} (opcional)` : label} hint="Queda anotado en la actividad del club."><input name="reason" required={!optional} maxLength={1000} /></Field>
      <Notice>{error}</Notice>
      <div className="dialog-actions"><button disabled={busy}>{busy ? 'Un momento…' : action}</button></div>
    </form>
  );
}

const nameOf = (a: Advance) => { const { month, fee } = advancedLabel(a); return [month, fee].filter(Boolean).join(', '); };
/** Por qué una cuota adelantada espera una decisión. */
export const whyAdvance = (a: Advance) => (a.status === 'SURPLUS' ? `Pagó ${pesos(a.amountCents)} y la cuota costó ${pesos(a.appliedCents)}` : 'Esa cuota no se cobró');

/** Lo que sobró de un adelanto, o un adelanto sin cuota, vuelve a la cuenta de la familia. */
export function ReleaseForm({ accountId, advance: a, saved }: { accountId: string; advance: Advance; saved: (message: string) => void }) {
  const { api } = useClub();
  return (
    <ReasonForm action={`Liberar ${pesos(a.heldCents)}`} send={async (reason) => {
      const { releasedCents } = await api<{ releasedCents: number }>(`/accounts/${accountId}/advances/${a.id}/release`, { method: 'POST', body: { reason } });
      saved(`Se liberaron ${pesos(releasedCents)} de ${nameOf(a)}.`);
    }}>
      <p>{nameOf(a)}. {whyAdvance(a)}.</p>
      <p><Money cents={a.heldCents} strong /> vuelven a la cuenta de la familia: se descuentan de lo que deba o de la próxima cuota. No se devuelve plata.</p>
    </ReasonForm>
  );
}

/** Deja asentado que alguien miró el pago. No mueve plata. */
export function ResolveForm({ review: r, saved }: { review: PaymentReviews['excess'][number]; saved: (message: string) => void }) {
  const { api } = useClub();
  return (
    <ReasonForm label="Qué decidiste" action="Marcar como revisado" send={async (reason) => {
      await api(`/payments/${r.paymentId}/review/resolve`, { method: 'POST', body: { reason } });
      saved(`Quedó revisado el pago de ${r.accountName}.`);
    }}>
      {r.reason === 'PRICE_UNCONFIRMED' ? (
        <>
          <p>{reviewFacts(r)}.</p>
          <p>Fijate en el medio de cobro qué día pagó. Si fue antes de que se emitiera la cuota, bonificá la diferencia desde la ficha de la familia antes de marcarlo.</p>
          <p>El pago sale de esta lista. No se mueve plata.</p>
        </>
      ) : (
        <>
          <p>El pago sale de esta lista. No se mueve plata: lo que sobra sigue en la cuenta de la familia para sus próximas cuotas.</p>
          <p>Si hay que devolverlo, abrí el pago en la ficha de la familia.</p>
        </>
      )}
    </ReasonForm>
  );
}

/** El recargo corresponde: queda en la cuenta y sale de la lista. */
export function KeepLateFeeForm({ fee: f, saved }: { fee: LateFeeToReview; saved: (message: string) => void }) {
  const { api } = useClub();
  return (
    <ReasonForm optional action="Dejar el recargo" send={async (reason) => {
      await api(`/late-fees/review/${f.chargeId}/keep`, { method: 'POST', body: reason ? { reason } : {} });
      saved(`Queda el recargo de ${pesos(f.amountCents)} de ${f.accountName}.`);
    }}>
      <p>{f.concept}</p>
      <p>{f.outstandingCents > 0 ? <>La familia sigue debiendo <Money cents={f.outstandingCents} strong /> de recargo.</> : 'El recargo ya está pago y queda así.'} Sale de esta lista.</p>
    </ReasonForm>
  );
}
