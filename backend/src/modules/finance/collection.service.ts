import { type NoticeChannel, Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, isUniqueViolation } from '../../shared/errors/http-error';
import { formatDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { requireAccount } from '../people/people.service';
import { chargeLedger, latestPromises } from './ledger-sql';

/**
 * Avisos de cobranza y promesas de pago. SOLO SE AGREGAN (un trigger de la base impide UPDATE y DELETE) y cada
 * alta queda auditada con quién y cuándo (regla 6). El envío del aviso es manual por WhatsApp: esto registra
 * que se hizo. Que una promesa esté cumplida o vencida no se guarda: se deriva de los pagos (ver `latestPromises`).
 */

/** Hasta cuántos días adelante se puede prometer un pago. */
export const MAX_PROMISE_DAYS = 90;

export interface NewNotice {
  channel: NoticeChannel;
  note?: string | null;
  /** Clave de idempotencia: reenviar el mismo pedido devuelve el mismo aviso. */
  requestId?: string | null;
}

export async function recordNotice(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  input: NewNotice,
  userId: string,
) {
  await requireAccount(tx, organizationId, accountId);
  if (input.requestId) {
    const prior = await tx.collectionNotice.findFirst({ where: { organizationId, requestId: input.requestId } });
    if (prior) return serializeNotice(prior);
  }
  try {
    const notice = await tx.collectionNotice.create({
      data: {
        organizationId, accountId, channel: input.channel, note: input.note ?? null,
        requestId: input.requestId ?? null, createdByUserId: userId,
      },
    });
    await audit(tx, organizationId, {
      userId, entity: 'collection_notice', entityId: notice.id, action: 'create',
      after: { accountId, channel: notice.channel, note: notice.note },
    });
    return serializeNotice(notice);
  } catch (err) {
    if (isUniqueViolation(err) && input.requestId) {
      const prior = await tx.collectionNotice.findFirst({ where: { organizationId, requestId: input.requestId } });
      if (prior) return serializeNotice(prior);
    }
    throw err;
  }
}

const serializeNotice = (n: { id: string; accountId: string; channel: NoticeChannel; note: string | null; createdAt: Date; createdByUserId: string }) => ({
  id: n.id, accountId: n.accountId, channel: n.channel, note: n.note, at: n.createdAt, userId: n.createdByUserId,
});

export interface NewPromise {
  promisedOn: Date;
  /** Por defecto, lo que la cuenta debe vencido hoy. */
  amountCents?: bigint | null;
  note?: string | null;
  requestId?: string | null;
}

/** Deuda vencida de una cuenta hoy: lo que falta de cada cargo con vencimiento anterior a `today`. */
export async function overdueOf(tx: TenantTransaction, organizationId: string, accountId: string, today: string): Promise<bigint> {
  const [row] = await tx.$queryRaw<{ overdue: bigint | null }[]>`
    WITH led AS (${chargeLedger(organizationId, Prisma.sql`AND c.account_id = ${accountId}::uuid`)})
    SELECT SUM(outstanding)::bigint AS overdue FROM led WHERE outstanding > 0 AND due_date < ${today}::date`;
  return row?.overdue ?? 0n;
}

export async function recordPromise(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  input: NewPromise,
  userId: string,
  today: string = todayInArgentina(),
) {
  await requireAccount(tx, organizationId, accountId);
  if (input.requestId) {
    const prior = await tx.paymentPromise.findFirst({ where: { organizationId, requestId: input.requestId } });
    if (prior) return serializePromise(prior, 'PENDING');
  }
  const promised = formatDateOnly(input.promisedOn);
  const limit = formatDateOnly(new Date(new Date(`${today}T00:00:00.000Z`).getTime() + MAX_PROMISE_DAYS * 86_400_000));
  if (promised < today) throw badRequest('La fecha prometida no puede ser una fecha pasada');
  if (promised > limit) throw badRequest(`Fecha prometida: como máximo ${MAX_PROMISE_DAYS} días adelante`);
  const amountCents = input.amountCents ?? (await overdueOf(tx, organizationId, accountId, today));
  if (amountCents <= 0n) throw conflict('La cuenta no tiene deuda vencida: indicá el monto prometido');
  try {
    const promise = await tx.paymentPromise.create({
      data: {
        organizationId, accountId, promisedOn: input.promisedOn, amountCents, note: input.note ?? null,
        requestId: input.requestId ?? null, createdByUserId: userId,
      },
    });
    await audit(tx, organizationId, {
      userId, entity: 'payment_promise', entityId: promise.id, action: 'create',
      after: { accountId, promisedOn: promised, amountCents, note: promise.note },
    });
    return serializePromise(promise, 'PENDING');
  } catch (err) {
    if (isUniqueViolation(err) && input.requestId) {
      const prior = await tx.paymentPromise.findFirst({ where: { organizationId, requestId: input.requestId } });
      if (prior) return serializePromise(prior, 'PENDING');
    }
    throw err;
  }
}

export type PromiseStatus = 'PENDING' | 'FULFILLED' | 'OVERDUE' | 'SUPERSEDED';

const serializePromise = (
  p: { id: string; accountId: string; promisedOn: Date; amountCents: bigint; note: string | null; createdAt: Date; createdByUserId: string },
  status: PromiseStatus,
) => ({
  id: p.id, accountId: p.accountId, promisedOn: formatDateOnly(p.promisedOn), amountCents: p.amountCents, note: p.note,
  at: p.createdAt, userId: p.createdByUserId, status,
});

/** Historial de avisos y promesas de una cuenta (lo último primero). El estado de la última promesa se deriva de los pagos. */
export async function getAccountCollection(
  tx: TenantTransaction,
  organizationId: string,
  accountId: string,
  today: string = todayInArgentina(),
  /** El teléfono solo viaja a quien tiene «Avisar deudores» o «Ver padrón». */
  includePhone = false,
) {
  const account = await requireAccount(tx, organizationId, accountId);
  const [notices, promises, latest] = await Promise.all([
    tx.collectionNotice.findMany({
      where: { organizationId, accountId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
      include: { createdBy: { select: { email: true } } },
    }),
    tx.paymentPromise.findMany({
      where: { organizationId, accountId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50,
      include: { createdBy: { select: { email: true } } },
    }),
    tx.$queryRaw<{ promise_id: string; status: 'PENDING' | 'FULFILLED' | 'OVERDUE'; paid_since: bigint }[]>`
      ${latestPromises(organizationId, today, Prisma.sql`AND account_id = ${accountId}::uuid`)}`,
  ]);
  const current = latest[0];
  return {
    accountId,
    phone: includePhone ? account.phone : null,
    notices: notices.map((n) => ({ ...serializeNotice(n), byEmail: n.createdBy.email })),
    promises: promises.map((p) => ({
      ...serializePromise(p, p.id === current?.promise_id ? current.status : 'SUPERSEDED'),
      byEmail: p.createdBy.email,
      paidSinceCents: p.id === current?.promise_id ? current.paid_since : null,
    })),
  };
}
