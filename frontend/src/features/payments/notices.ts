import type { NoticeAccount, NoticeReason, PaymentNotice } from '../../shared/types/api';
import { pesos } from '../../shared/utils/format.ts';

const ORDER: NoticeReason[] = ['duplicate', 'account-unavailable', 'provider-error', 'not-found'];

const TITLES: Record<NoticeReason, string> = {
  duplicate: 'Pagos repetidos',
  'account-unavailable': 'De una cuenta sin conexión',
  'provider-error': 'No se pudieron consultar',
  'not-found': 'No aparecen',
};

/** Qué pasó y qué hacer, en palabras de quien cobra. `name` es el medio de cobro. */
const HELP: Record<NoticeReason, (name: string) => string> = {
  duplicate: (name) => `El mismo cobro se pagó dos veces, y los dos pagos están cargados. Devolvé desde ${name} el pago que indica cada línea y registralo acá. Si quien pagó prefiere dejarlo para sus próximas cuotas, cerrá el aviso.`,
  'account-unavailable': (name) => `${name} avisó de estos pagos, pero MiClub ya no tiene acceso a esa cuenta para ver los datos. Volvé a conectarla y se revisan solos.`,
  'provider-error': (name) => `${name} avisó de estos pagos y no contestó cuando los fuimos a buscar. Fijate en tu cuenta de ${name} si entraron.`,
  'not-found': (name) => `${name} avisó de estos pagos, pero al buscarlos dice que no existen. Fijate en tu cuenta de ${name}. Si no están, podés cerrar los avisos.`,
};

export interface NoticeGroup { reason: NoticeReason; title: string; help: string; notices: PaymentNotice[] }

/** Los avisos de una cuenta separados por motivo, con lo que hay que resolver primero. */
export const byReason = ({ providerName, notices }: NoticeAccount): NoticeGroup[] =>
  ORDER.map((reason) => ({ reason, title: TITLES[reason], help: HELP[reason](providerName), notices: notices.filter((n) => n.reason === reason) }))
    .filter((group) => group.notices.length > 0);

/** Qué informó el medio de cobro. Sin dato no se supone: puede ser plata que entró o que salió. */
export function whatHappened({ paymentStatus, refundedCents, match }: Pick<PaymentNotice, 'paymentStatus' | 'refundedCents' | 'match'>): string {
  if (paymentStatus === 'APPROVED') return 'Pago aprobado';
  if (paymentStatus === 'REVERSED') return match?.reversed ? 'Pago devuelto, ya registrado' : 'Pago devuelto';
  if (paymentStatus === 'PARTIAL_REFUND') return refundedCents === null ? 'Se devolvió una parte' : `Se devolvió una parte: ${pesos(refundedCents)}`;
  return 'No se sabe si fue un pago o una devolución';
}

/** Un repetido cuyo otro pago, descontado lo devuelto, ya no cubre la cuota: este no hay que devolverlo. */
export const otherGone = ({ reason, match }: Pick<PaymentNotice, 'reason' | 'match'>): boolean =>
  reason === 'duplicate' && match !== null && match.paymentId !== null && !match.reversed && !match.surplus;

/** La devolución se registra entera: una parcial no se ofrece, porque borraría más de lo que se devolvió. */
export const canRefund = ({ reason, paymentStatus, match }: Pick<PaymentNotice, 'reason' | 'paymentStatus' | 'match'>): boolean =>
  match !== null && match.paymentId !== null && !match.reversed && paymentStatus !== 'PARTIAL_REFUND' && !otherGone({ reason, match });
