import type { PrismaClient } from '@prisma/client';
import { withTenant } from '../infrastructure/database/tenant';
import { createRuntimeClient } from '../infrastructure/database/runtimeClient';
import { createBillingPeriod, issueBillingPeriod } from '../modules/finance/billing-periods.service';
import { previewFees } from '../modules/finance/fees.service';
import { recordManualPayment } from '../modules/payments/payments.service';
import { createAccount, createCategory } from '../modules/people/people.service';
import { todayInArgentina } from '../shared/utils/dates';

/**
 * Datos inventados para una demo: `npm run seed:demo -- <id del club>`.
 * Carga un club ya creado y vacío, con los mismos servicios que usa la API. No toca un
 * club que tenga cuentas.
 */
const LAST = ['Gómez', 'Pérez', 'Ruiz', 'Acosta', 'Benítez', 'Sosa', 'Molina', 'Ferreyra', 'Ledesma', 'Ojeda'];
const FIRST = ['Ana', 'Luis', 'Marta', 'Juan', 'Sofía', 'Pedro', 'Elena', 'Bruno'];
/** El seed escribe decenas de cuentas y pagos en una transacción: el límite de 5 s no alcanza. */
const SEED_TRANSACTION_TIMEOUT_MS = 120_000;
const day = (year: number, month: number, date: number) => new Date(Date.UTC(year, month - 1, date));

async function seed(client: PrismaClient, organizationId: string): Promise<string> {
  const userId = await withTenant(organizationId, async (tx) => {
    const owner = await tx.organizationMembership.findFirst({ where: { organizationId, role: 'OWNER', deletedAt: null } });
    if (!owner) throw new Error('No hay un club con ese id. Crealo primero desde la app');
    if (await tx.account.count({ where: { organizationId } })) throw new Error('El club ya tiene cuentas: no se toca');
    return owner.userId;
  }, client);

  const [year, month] = todayInArgentina().split('-').map(Number) as [number, number];
  const months = [2, 1, 0].map((back) => {
    const first = day(year, month - back, 1);
    return { year: first.getUTCFullYear(), month: first.getUTCMonth() + 1 };
  });
  const joinedOn = day(year - 1, 3, 1);

  const accountIds = await withTenant(organizationId, async (tx) => {
    const categories: { id: string }[] = [];
    for (const [name, amountCents] of [['Activo', 1_500_000n], ['Cadete', 850_000n], ['Vitalicio', 0n]] as const) {
      categories.push(await createCategory(tx, organizationId, { name, amountCents, validFrom: joinedOn }, userId));
    }
    const ids: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const lastName = LAST[i % LAST.length]!;
      const size = i % 5 === 0 ? 3 : 1;
      const people = Array.from({ length: size }, (_, n) => ({
        lastName, firstName: FIRST[(i + Math.floor(i / LAST.length) + n) % FIRST.length]!,
        categoryId: categories[n === 2 ? 1 : i % 13 === 12 ? 2 : 0]!.id, joinedOn, dni: String(30_000_000 + i * 10 + n),
      }));
      // Teléfonos con prefijo inexistente: ningún mensaje de la demo le llega a nadie.
      ids.push((await createAccount(tx, organizationId, { phone: `221 000${String(1000 + i)}`, people }, userId)).id);
    }
    return ids;
  }, client, { timeoutMs: SEED_TRANSACTION_TIMEOUT_MS });

  for (const [index, period] of months.entries()) {
    await withTenant(organizationId, async (tx) => {
      const created = await createBillingPeriod(tx, organizationId, { ...period, dueDate: day(period.year, period.month, 10) });
      const { items } = await previewFees(tx, organizationId, created.id);
      await issueBillingPeriod(tx, organizationId, created.id, items, userId);
      for (const [i, accountId] of accountIds.entries()) {
        const fee = items.find((item) => item.accountId === accountId);
        // Cada mes paga un poco menos de gente: queda mora de distinta antigüedad.
        if (!fee || i % 10 > 8 - index * 2) continue;
        await recordManualPayment(tx, organizationId, {
          accountId, amountCents: fee.amountCents, method: i % 2 ? 'CASH' : 'TRANSFER',
          paidAt: new Date(Math.min(day(period.year, period.month, 5).getTime() + 15 * 3600_000, Date.now())),
          externalReference: null, notes: null,
        }, userId);
      }
    }, client, { timeoutMs: SEED_TRANSACTION_TIMEOUT_MS });
  }
  return `${accountIds.length} cuentas y ${months.length} períodos`;
}

async function main(): Promise<void> {
  const organizationId = process.argv[2];
  const url = process.env.RUNTIME_DATABASE_URL;
  if (!organizationId || !url) throw new Error('Uso: RUNTIME_DATABASE_URL=… npm run seed:demo -- <id del club>');
  const client = createRuntimeClient(url);
  try {
    console.log(`Listo: ${await seed(client, organizationId)}.`);
  } finally {
    await client.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
