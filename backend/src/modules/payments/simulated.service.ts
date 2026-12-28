import type { Services } from '../../config/services';
import { withTenant } from '../../infrastructure/database/tenant';
import { isSimulated, SIMULATED_KEY_PURPOSE, type SimulatedProvider } from '../../infrastructure/payments/fake';
import { SIMULATED } from '../../infrastructure/payments/info';
import { conflict, notFound } from '../../shared/errors/http-error';
import { lockAccount } from '../finance/ledger.service';
import { providersOf } from './providers';
import { receiveNotification } from './sync.service';

/**
 * La página de pago simulada (solo existe si el proveedor simulado está configurado, y en
 * producción nunca lo está). Autoriza la clave firmada que viaja en la URL del checkout: la
 * recibe quien inició el cobro, y sirve para ese cobro y nada más.
 *
 * No escribe en el ledger: guarda la elección en el "servidor" simulado y manda el aviso.
 */
export type SimulatedResult = 'approve' | 'pending' | 'reject';
const STATUS = { approve: 'APPROVED', pending: 'PENDING', reject: 'REJECTED' } as const;

function open(services: Services, key: string) {
  const provider = providersOf(services).find(isSimulated) as SimulatedProvider | undefined;
  const payload = provider && services.crypto?.verify(SIMULATED_KEY_PURPOSE, key);
  if (!provider || !payload) throw notFound('El cobro simulado no existe');
  const [organizationId, intentId] = payload.split('|') as [string, string];
  return { provider, organizationId, intentId };
}

export async function simulatedCheckout(services: Services, key: string) {
  const { organizationId, intentId } = open(services, key);
  return withTenant(organizationId, async (tx) => {
    const intent = await tx.paymentIntent.findFirst({ where: { organizationId, id: intentId, provider: SIMULATED.id } });
    if (!intent) throw notFound('El cobro simulado no existe');
    const organization = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { name: true } });
    const attempt = await tx.simulatedPayment.findFirst({
      where: { organizationId, intentId }, orderBy: { createdAt: 'desc' },
    });
    return {
      providerName: SIMULATED.displayName,
      organizationName: organization.name,
      amountCents: intent.amountCents,
      status: attempt?.status ?? null,
      expired: intent.expiresAt.getTime() <= Date.now(),
    };
  }, services.client);
}

export async function resolveSimulatedCheckout(services: Services, key: string, result: SimulatedResult) {
  const { provider, organizationId, intentId } = open(services, key);
  const status = STATUS[result];
  const { payment, accountId } = await withTenant(organizationId, async (tx) => {
    const intent = await tx.paymentIntent.findFirst({ where: { organizationId, id: intentId, provider: provider.id } });
    if (!intent) throw notFound('El cobro simulado no existe');
    // Serializa dos clics: el segundo ve la elección del primero.
    await lockAccount(tx, intent.accountId);
    const integration = await tx.paymentIntegration.findFirst({
      where: { organizationId, provider: provider.id, status: 'CONNECTED' }, select: { providerUserId: true },
    });
    if (!integration) throw conflict(`El club ya no tiene conectado el ${provider.displayName.toLowerCase()}`);
    const live = await tx.simulatedPayment.findFirst({ where: { organizationId, intentId, status: { not: 'REJECTED' } } });
    const expired = intent.expiresAt.getTime() <= Date.now();
    // Un cobro aprobado no cambia; repetirlo vuelve a avisar, y el aviso se deduplica.
    if (live?.status === 'APPROVED') {
      if (status !== 'APPROVED') throw conflict('Este cobro ya se aprobó');
      return { payment: live, accountId: intent.providerUserId ?? integration.providerUserId };
    }
    if (expired) throw conflict('El link de pago venció. Empezá de nuevo');
    const data = { status, updatedAt: new Date() };
    const saved = live
      ? await tx.simulatedPayment.update({ where: { id: live.id, organizationId }, data })
      : await tx.simulatedPayment.create({ data: { organizationId, intentId, amountCents: intent.amountCents, ...data } });
    // El aviso sale de la cuenta con la que se creó el checkout, como en un proveedor real.
    return { payment: saved, accountId: intent.providerUserId ?? integration.providerUserId };
  }, services.client);

  // El mismo camino que un aviso real: firma, deduplicación, cola, consulta y ledger.
  await receiveNotification(services, provider.webhookSlug, provider.notice(accountId, payment.id, payment.status));
  return { status: payment.status };
}
