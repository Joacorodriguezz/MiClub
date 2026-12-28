import { randomUUID } from 'node:crypto';
import type { Services } from '../../config/services';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly } from '../../shared/utils/dates';
import { normalizeText } from '../../shared/utils/text';
import type { AdvanceSlot } from '../finance/advances';
import { runAiTask } from '../ai/ai.service';
import { audit, toJson } from '../audit/audit.service';
import { accountsSharingName, listBalances } from '../finance/balances.service';
import { recordManualPayment } from './payments.service';
import type { CandidateAccount } from './transfer-review';
import { RANKING_PROMPT, rankingSchema, suggestFor, type Suggestion } from './transfer-suggestion';

export type { Suggestion };

export async function addTransfers(
  tx: TenantTransaction,
  organizationId: string,
  items: { description: string; amountCents: bigint; occurredOn: Date; externalReference?: string | null }[],
): Promise<{ createdCount: number; skippedCount: number }> {
  const data = items.map((item) => ({
    ...item, id: randomUUID(), organizationId, externalReference: item.externalReference ?? `manual:${randomUUID()}`,
  }));
  const { count } = await tx.transfer.createMany({ data, skipDuplicates: true });
  const created = await tx.transfer.findMany({
    where: { organizationId, id: { in: data.map((d) => d.id) } }, select: { id: true },
  });
  for (const { id } of created) {
    await enqueue(tx, organizationId, { type: 'transfers.suggest', payload: { id }, dedupeKey: `transfer:${id}` });
  }
  return { createdCount: count, skippedCount: items.length - count };
}

async function candidateAccounts(tx: TenantTransaction, organizationId: string) {
  const { accounts } = await listBalances(tx, organizationId);
  const people = await tx.person.findMany({
    where: { organizationId, status: { not: 'INACTIVE' } }, select: { accountId: true, firstName: true, lastName: true },
  });
  const aliases = await tx.payerAlias.findMany({ where: { organizationId }, select: { accountId: true, alias: true } });
  const group = <T extends { accountId: string }>(rows: T[], text: (row: T) => string) => {
    const map = new Map<string, string[]>();
    for (const row of rows) map.set(row.accountId, [...(map.get(row.accountId) ?? []), text(row)]);
    return map;
  };
  const names = group(people, (p) => `${p.firstName} ${p.lastName}`);
  const aliasOf = group(aliases, (a) => a.alias);
  return accounts.map((a): CandidateAccount & { name: string } => ({
    clubId: organizationId, accountId: a.id, name: a.name, names: names.get(a.id) ?? [a.name],
    confirmedAliases: aliasOf.get(a.id) ?? [], openDebtCents: a.debtCents,
  }));
}

/** Trabajo `transfers.suggest`: reglas primero; la IA solo ordena hasta 5 candidatos. */
export async function suggestTransfer(services: Services, organizationId: string, id: string): Promise<void> {
  const { client, ai } = services;
  const { transfer, accounts } = await withTenant(organizationId, async (tx) => ({
    transfer: await tx.transfer.findFirst({ where: { organizationId, id, status: 'PENDING' } }),
    accounts: await candidateAccounts(tx, organizationId),
  }), client);
  if (!transfer) return;

  const suggestion = await suggestFor(organizationId, transfer, accounts, async (input) => {
    // La respuesta puede nombrar a un socio: no se guarda en la caché.
    const result = await runAiTask(client, ai, organizationId, 'transfer-ranking', {
      system: RANKING_PROMPT, schema: rankingSchema, input, cacheResult: false,
    });
    return result.ok ? result.value : null;
  });
  await withTenant(organizationId, (tx) =>
    tx.transfer.updateMany({ where: { id, organizationId, status: 'PENDING' }, data: { suggestion: toJson(suggestion) } }), client);
}

export async function listTransfers(
  tx: TenantTransaction,
  organizationId: string,
  /** Teléfono y final del DNI, para distinguir cuentas homónimas: solo para quien puede ver el padrón. */
  { contact }: { contact: boolean },
) {
  const rows = await tx.transfer.findMany({
    where: { organizationId, status: 'PENDING' }, orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }], take: 200,
  });
  // Puede haber tres «Familia Gómez»: sin los nombres de pila no se sabe cuál es cuál.
  const suggestionOf = (t: (typeof rows)[number]) => t.suggestion as Suggestion | null;
  const accountIds = [...new Set(rows.flatMap((t) => suggestionOf(t)?.candidates.map((c) => c.accountId) ?? []))];
  const people = await tx.person.findMany({
    where: { organizationId, accountId: { in: accountIds }, status: { not: 'INACTIVE' } },
    orderBy: [{ birthDate: { sort: 'asc', nulls: 'last' } }, { firstName: 'asc' }], select: { accountId: true, firstName: true, dni: true },
  });
  const shared = await accountsSharingName(tx, organizationId, accountIds);
  const phones = new Map(contact
    ? (await tx.account.findMany({ where: { organizationId, id: { in: accountIds } }, select: { id: true, phone: true } })).map((a) => [a.id, a.phone])
    : []);
  const identify = (accountId: string) => {
    const members = people.filter((p) => p.accountId === accountId);
    return {
      members: members.map((p) => p.firstName),
      sharedName: shared.has(accountId),
      phone: phones.get(accountId) ?? null,
      dniEnding: (contact && members.find((p) => p.dni)?.dni?.slice(-3)) || null,
    };
  };
  return rows.map((t) => {
    const suggestion = suggestionOf(t);
    return {
      id: t.id, description: t.description, amountCents: t.amountCents, occurredOn: formatDateOnly(t.occurredOn),
      suggestion: suggestion && { ...suggestion, candidates: suggestion.candidates.map((c) => ({ ...c, ...identify(c.accountId) })) },
    };
  });
}

async function lockPending(tx: TenantTransaction, organizationId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM transfers WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
  const transfer = await tx.transfer.findFirst({ where: { organizationId, id } });
  if (!transfer) throw notFound('Transferencia inexistente');
  if (transfer.status !== 'PENDING') throw conflict('La transferencia ya se resolvió');
  return transfer;
}

/** El acto humano: recién acá la transferencia es un pago. Recuerda al pagador. */
export async function confirmTransfer(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  input: { accountId: string; remember: boolean; advance?: AdvanceSlot[] },
  userId: string,
) {
  const transfer = await lockPending(tx, organizationId, id);
  const { payment } = await recordManualPayment(
    tx,
    organizationId,
    {
      accountId: input.accountId, amountCents: transfer.amountCents, method: 'TRANSFER',
      // Mediodía en Argentina: la fecha no se corre.
      paidAt: new Date(transfer.occurredOn.getTime() + 15 * 3600_000),
      externalReference: transfer.externalReference, notes: transfer.description,
      ...(input.advance ? { advance: input.advance } : {}),
    },
    userId,
    // La transferencia ya entró: lo que sobre no se rechaza, queda para revisar.
    { acceptExcess: true },
  );
  await tx.transfer.update({
    where: { id, organizationId },
    data: { status: 'CONFIRMED', paymentId: payment.id, resolvedByUserId: userId, resolvedAt: new Date() },
  });
  const alias = normalizeText(transfer.description);
  if (input.remember && alias) {
    await tx.payerAlias.createMany({
      data: [{ organizationId, accountId: input.accountId, alias, confirmedByUserId: userId }], skipDuplicates: true,
    });
  }
  const suggested = (transfer.suggestion as Suggestion | null)?.accountId ?? null;
  await audit(tx, organizationId, {
    userId, entity: 'transfer', entityId: id, action: 'confirm',
    before: { suggestedAccountId: suggested }, after: { accountId: input.accountId, paymentId: payment.id },
  });
  return { paymentId: payment.id };
}

export async function discardTransfer(tx: TenantTransaction, organizationId: string, id: string, userId: string) {
  await lockPending(tx, organizationId, id);
  await tx.transfer.update({
    where: { id, organizationId }, data: { status: 'DISCARDED', resolvedByUserId: userId, resolvedAt: new Date() },
  });
  await audit(tx, organizationId, { userId, entity: 'transfer', entityId: id, action: 'discard' });
}
