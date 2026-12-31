import type { Services } from '../../config/services';
import { withTenant } from '../../infrastructure/database/tenant';
import type { ProviderContext, ProviderPayment } from '../../infrastructure/payments/provider';
import { conflict, type HttpError } from '../../shared/errors/http-error';
import { refundedByPayment } from '../finance/advances';
import { allocateOpenBalance, lockAccount } from '../finance/ledger.service';
import { registerRefund } from '../finance/refunds';
import { withAccessToken } from './access-token';
import { isAppPayment, providerOf } from './entry';
import { getIntentPayments, isSurplus } from './intent-payments';
import { providerById, type OnlineServices } from './providers';
import { withRetiredToken } from './retired.service';

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

/** De un pago con una parte devuelta no se registra la devolución total. */
export const partialRefund = (providerName: string, refundedCents: bigint) => conflict(
  `${providerName} informa que de este pago se devolvió una parte (${pesos.format(Number(refundedCents) / 100)}). Quedó anotada como devolución parcial: no se puede registrar como total.`,
);

/**
 * Antes de registrar a mano una devolución se le pregunta al medio de cobro: el ledger puede no haber procesado todavía
 * un aviso. Corre fuera de la transacción (consulta por red); `recordAppRefund` vuelve a mirar el ledger con la cuenta
 * bloqueada.
 *
 * - No registra como total un pago del que se devolvió una parte: anota esa parte (`registerRefund`) y avisa.
 * - `repeated`: solo si el medio de cobro confirma que los otros pagos del cobro siguen cubriendo la cuota.
 * - Sin acceso a la cuenta con la que se cobró, una devolución desde la ficha se acepta (es la única forma de
 *   registrarla); la de un repetido no.
 */
export async function confirmRefund(
  services: Services, organizationId: string, accountId: string, paymentId: string, repeated: boolean,
): Promise<void> {
  const found = await withTenant(organizationId, async (tx) => {
    const payment = await tx.payment.findFirst({
      where: { organizationId, accountId, id: paymentId }, include: { reversal: true },
    });
    // Lo demás (no existe, manual, ya revertido) lo resuelve `recordAppRefund`.
    if (!payment || payment.reversal || !isAppPayment(payment.method)) return null;
    const intent = payment.intentId ? await getIntentPayments(tx, organizationId, payment.intentId) : null;
    const providerId = providerOf(payment).provider;
    if (!providerId) return null;
    const origin = payment.intentId
      ? await tx.paymentIntent.findFirst({ where: { organizationId, id: payment.intentId }, select: { providerUserId: true } })
      : null;
    const account = origin?.providerUserId ?? (await tx.paymentIntegration.findFirst({
      where: { organizationId, provider: providerId }, select: { providerUserId: true },
    }))?.providerUserId;
    const surplus = intent !== null && isSurplus(intent.amountCents, intent.payments, paymentId,
      await refundedByPayment(tx, organizationId, intent.payments.map((p) => p.id)));
    return { payment, intent, surplus, providerId, account };
  }, services.client!);
  if (!found) return;
  const { payment, intent, surplus, providerId, account } = found;
  // El repetido que el ledger ya no sostiene lo rechaza `recordAppRefund`.
  if (repeated && !surplus) return;

  const provider = providerById(services, providerId);
  const name = provider?.displayName ?? 'el medio de cobro';
  const unconfirmed = () => conflict(`No pudimos confirmarlo con ${name}. Probá en unos minutos.`);
  const noAccess = () => conflict(
    `No pudimos confirmarlo con ${name}: no tenemos acceso a la cuenta con la que se cobró. Volvé a conectarla, o registrá la devolución desde la ficha de la familia.`,
  );

  /** `null`: no hay acceso a la cuenta. `{ payment: null }`: el medio de cobro no lo encuentra. */
  const consult = async (externalReference: string | null): Promise<{ payment: ProviderPayment | null } | null> => {
    const resourceId = externalReference?.slice(externalReference.indexOf(':') + 1);
    if (!provider || !account || !resourceId || !services.crypto) return null;
    const online = services as OnlineServices;
    const get = async (token: string, context: ProviderContext) =>
      ({ payment: await provider.getPayment(token, resourceId, context) });
    try {
      return await withAccessToken(online, organizationId, provider, get, account)
        ?? await withRetiredToken(online, organizationId, provider, account, get);
    } catch {
      throw unconfirmed();
    }
  };
  const partial = (p: ProviderPayment | null) => p !== null && p.status === 'APPROVED' && p.refundedCents > 0n;

  /** La parte devuelta que informa el proveedor entra al ledger igual que si hubiera llegado el aviso. */
  const note = (id: string, refundedCents: bigint) => withTenant(organizationId, async (tx) => {
    await lockAccount(tx, accountId);
    const live = await tx.payment.findFirst({ where: { organizationId, accountId, id, reversal: null }, select: { id: true } });
    if (live && await registerRefund(tx, organizationId, id, refundedCents)) await allocateOpenBalance(tx, organizationId, accountId);
  }, services.client!);

  const target = await consult(payment.externalReference);
  if (target && partial(target.payment)) {
    const { refundedCents } = target.payment!;
    await note(paymentId, refundedCents);
    throw partialRefund(name, refundedCents);
  }
  if (!repeated) return;
  if (!target) throw noAccess();

  let covered = 0n;
  let problem: HttpError | null = null;
  for (const other of intent!.payments.filter((p) => p.id !== paymentId && !p.reversal)) {
    const seen = await consult(other.externalReference);
    if (!seen) throw noAccess();
    if (!seen.payment) throw unconfirmed();
    const number = seen.payment.id;
    if (seen.payment.status !== 'APPROVED') {
      problem = conflict(`El pago número ${number} ${seen.payment.status === 'REVERSED' ? `ya figura devuelto en ${name}` : `no figura aprobado en ${name}`}. No devuelvas este: es el que cubre la cuota.`);
      continue;
    }
    if (partial(seen.payment)) {
      await note(other.id, seen.payment.refundedCents);
      problem = conflict(`${name} informa que del pago número ${number} se devolvió una parte. Revisalo antes de devolver este.`);
    }
    covered += other.amountCents - seen.payment.refundedCents;
  }
  if (covered < intent!.amountCents) throw problem ?? unconfirmed();
}
