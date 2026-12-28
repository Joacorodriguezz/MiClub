import { z } from 'zod';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { optionalText } from '../../shared/validation/body';
import { audit } from '../audit/audit.service';

/** Dígito verificador de un bloque de CBU: pesos 3, 1, 7, 9 desde la derecha. */
function checkDigit(digits: string): number {
  const weights = [3, 1, 7, 9];
  const sum = [...digits].reverse().reduce((acc, d, i) => acc + Number(d) * weights[i % 4]!, 0);
  return (10 - (sum % 10)) % 10;
}

/** CBU o CVU: 22 dígitos en dos bloques (8 y 14), cada uno terminado en su dígito verificador. */
export function isValidCbu(cbu: string): boolean {
  if (!/^\d{22}$/.test(cbu) || /^0+$/.test(cbu)) return false;
  return checkDigit(cbu.slice(0, 7)) === Number(cbu[7]) && checkDigit(cbu.slice(8, 21)) === Number(cbu[21]);
}

const blank = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);

export const transferDetailsBody = z.object({
  alias: z.preprocess(blank, z.string().trim().regex(/^[A-Za-z0-9.-]{6,20}$/, 'lleva de 6 a 20 letras, números, puntos o guiones').nullish()),
  // Se puede pegar con espacios o guiones.
  cbu: z.preprocess(
    (v) => (typeof v === 'string' ? blank(v.replace(/[\s-]/g, '')) : v),
    z.string().refine(isValidCbu, 'el número no es válido. Revisá los 22 dígitos').nullish(),
  ),
  holder: optionalText(120),
  notes: optionalText(300),
}).superRefine((d, ctx) => {
  const reachable = Boolean(d.alias || d.cbu);
  if (reachable && !d.holder) ctx.addIssue({ code: 'custom', path: ['holder'], message: 'es obligatorio' });
  if (!reachable && (d.holder || d.notes)) ctx.addIssue({ code: 'custom', path: ['alias'], message: 'cargá el alias, el CBU o el CVU' });
});

export interface TransferDetails {
  alias: string | null;
  cbu: string | null;
  holder: string;
  notes: string | null;
}

const select = { alias: true, cbu: true, holder: true, notes: true } as const;

/** Null si el club no cargó a dónde transferir. */
export async function getTransferDetails(tx: TenantTransaction, organizationId: string): Promise<TransferDetails | null> {
  const row = await tx.transferDetails.findFirst({ where: { organizationId }, select });
  return row?.holder ? { ...row, holder: row.holder } : null;
}

/** Guarda los datos (todos vacíos: el club deja de mostrarlos) y deja en la auditoría lo anterior y lo nuevo. */
export async function saveTransferDetails(
  tx: TenantTransaction, organizationId: string, userId: string, input: z.infer<typeof transferDetailsBody>,
): Promise<TransferDetails | null> {
  // Dos cambios a la vez se ordenan: si no, la auditoría de uno diría un valor anterior que no era.
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
  const before = await getTransferDetails(tx, organizationId);
  const data = { alias: input.alias ?? null, cbu: input.cbu ?? null, holder: input.holder ?? null, notes: input.notes ?? null };
  const changed = (Object.keys(data) as (keyof typeof data)[]).some((key) => data[key] !== (before?.[key] ?? null));
  if (!changed) return before;
  await tx.transferDetails.upsert({
    where: { organizationId }, create: { organizationId, ...data, updatedByUserId: userId }, update: { ...data, updatedByUserId: userId },
  });
  const after = await getTransferDetails(tx, organizationId);
  await audit(tx, organizationId, { userId, entity: 'transfer_details', entityId: organizationId, action: 'update', before, after });
  return after;
}
