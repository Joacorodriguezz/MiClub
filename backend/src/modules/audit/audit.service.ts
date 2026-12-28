import type { Prisma } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';

export interface AuditEntry {
  /** Null cuando lo hizo el sistema (jobs, webhooks). */
  userId: string | null;
  entity: string;
  entityId: string;
  action: string;
  before?: unknown;
  after?: unknown;
}

/** BigInt y Date no entran en JSON: se guardan como texto. */
export function toJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

/** Registra quién hizo qué, en la misma transacción que el cambio (regla 6). */
export async function audit(
  tx: TenantTransaction,
  organizationId: string,
  entry: AuditEntry,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      organizationId,
      userId: entry.userId,
      entity: entry.entity,
      entityId: entry.entityId,
      action: entry.action,
      before: entry.before === undefined ? undefined : toJson(entry.before),
      after: entry.after === undefined ? undefined : toJson(entry.after),
    },
  });
}
