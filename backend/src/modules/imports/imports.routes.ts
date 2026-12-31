import express, { Router } from 'express';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { badRequest, HttpError } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { parseWith } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import type { SessionAuth } from '../../shared/types/session-auth';
import { MAX_FILE_BYTES, readSpreadsheet } from './file';
import { confirmBatch, correctPlan, correctRowDni, createBatch, findBatch, previewBatch } from './imports.service';
import { planSchema } from './plan';

/** Confirmar un padrón grande escribe miles de filas; el límite de 5 s de Prisma no alcanza. */
const CONFIRM_TRANSACTION_TIMEOUT_MS = 60_000;

const rowList = z.array(z.number().int().min(0)).max(5000).default([]);
const confirmation = z.object({
  excludedRows: rowList, splitGroups: rowList, expectedPeople: z.number('es obligatorio').int().min(1),
  version: z.string('es obligatorio').max(64),
});

const rowNumber = z.coerce.number().int().min(0).max(1_000_000);
const rowDni = z.object({ dni: z.string().max(30), version: z.string('es obligatorio').max(64) });

/** Importador de padrón (IA-1): archivo → plan → previsualización → confirmación. */
export function createImportsRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  const [guard, access, upload] = tenantRoute(
    auth,
    'members.edit',
    async ({ req, organizationId, run, userId }) => {
      if (!services) throw new HttpError(503, 'Servicio no configurado');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw badRequest('Falta el archivo');
      let fileName = 'padrón';
      try {
        fileName = decodeURIComponent(req.get('X-File-Name') ?? '').slice(0, 200) || fileName;
      } catch {
        // Un nombre mal codificado no impide importar.
      }
      const sheets = await readSpreadsheet(req.body);
      const batch = await run(async (tx) => createBatch(tx, services, organizationId, { fileName, sheets }, await userId(tx)));
      services.wakeWorker();
      return { id: batch.id, status: batch.status };
    },
    { status: 201 },
  );
  // La sesión se valida antes de recibir el archivo.
  router.post('/imports', guard!, access!, express.raw({ type: () => true, limit: MAX_FILE_BYTES }), upload!);

  router.get(
    '/imports/:id',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => previewBatch(tx, organizationId, await findBatch(tx, organizationId, id)));
    }),
  );
  router.put(
    '/imports/:id/plan',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      const plan = parseWith(planSchema, req.body);
      return run(async (tx) => previewBatch(tx, organizationId, await correctPlan(tx, organizationId, id, plan)));
    }),
  );
  router.put(
    '/imports/:id/rows/:row/dni',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run }) => {
      const id = parseUuid(req.params.id, 'id');
      const row = parseWith(rowNumber, req.params.row);
      const { dni, version } = parseWith(rowDni, req.body);
      return run(async (tx) => previewBatch(tx, organizationId, await correctRowDni(tx, organizationId, id, row, dni, version)));
    }),
  );
  router.post(
    '/imports/:id/confirm',
    tenantRoute(auth, 'members.edit', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const input = parseWith(confirmation, req.body);
      // Crea todas las cuentas y personas del archivo en una transacción.
      return run(async (tx) => confirmBatch(tx, organizationId, id, input, await userId(tx)), {
        timeoutMs: CONFIRM_TRANSACTION_TIMEOUT_MS,
      });
    }),
  );
  return router;
}
