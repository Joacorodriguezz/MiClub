import type { TenantTransaction } from './tenant';

/** Desde cuántas filas nuevas una carga se considera masiva y vale la pena actualizar las estadísticas. */
export const BULK_ROWS = 200;

/**
 * Actualiza las estadísticas del planificador (ANALYZE) después de una carga masiva. Sin ellas, la
 * consulta de deudores y el resumen pueden tardar minutos justo después de importar o emitir. Va por
 * `app_analyze_after_bulk()` (SECURITY DEFINER): el rol de runtime no es dueño de las tablas.
 */
export async function analyzeAfterBulk(tx: TenantTransaction, rows: number): Promise<void> {
  if (rows < BULK_ROWS) return;
  await tx.$executeRaw`SELECT app_analyze_after_bulk()`;
}
