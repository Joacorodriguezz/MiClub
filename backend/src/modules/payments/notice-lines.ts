import { type TenantTransaction } from '../../infrastructure/database/tenant';

/**
 * Las líneas pendientes de un pago y su versión, leídas antes de consultar al proveedor. Lo
 * consultado solo puede cerrar esas: una entrega posterior cambia la versión y queda pendiente.
 */
export const pendingVersions = (tx: TenantTransaction, organizationId: string, provider: string, resourceId?: string) =>
  tx.webhookEvent.findMany({
    where: { organizationId, provider, processedAt: null, ...(resourceId ? { resourceId } : {}) },
    select: { id: true, resourceId: true, version: true },
  });
