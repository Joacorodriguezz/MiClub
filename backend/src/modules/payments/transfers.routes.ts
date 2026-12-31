import { Router } from 'express';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { tenantRoute } from '../../shared/http/routes';
import { advanceList } from '../../shared/validation/advance';
import { cents, dateOnly, optionalText, parseWith, text, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { aiMetrics } from '../ai/ai.service';
import type { SessionAuth } from '../../shared/types/session-auth';
import { HttpError } from '../../shared/errors/http-error';
import { getCollectionRules } from '../finance/collection-rules.service';
import { addTransfers, confirmTransfer, discardTransfer, listTransfers } from './transfers.service';

const newTransfers = z.object({
  transfers: z
    .array(z.object({ description: text(300), amountCents: cents(), occurredOn: dateOnly, externalReference: optionalText(180) }))
    .min(1)
    .max(200, 'hasta 200 por vez'),
});
const confirmation = z.object({ accountId: uuid, remember: z.boolean().default(true), advance: advanceList.optional() });

/** Conciliación de transferencias (IA-2). Sugerir es del sistema; aplicar, de una persona. */
export function createTransfersRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  router.get(
    '/transfers',
    tenantRoute(auth, 'transfers.reconcile', async ({ organizationId, run, can }) => {
      const contact = await can('members.view');
      return { transfers: await run((tx) => listTransfers(tx, organizationId, { contact })) };
    }),
  );
  router.post(
    '/transfers',
    tenantRoute(
      auth, 'transfers.reconcile',
      async ({ req, organizationId, run }) => {
        const { transfers } = parseWith(newTransfers, req.body);
        const result = await run(async (tx) => {
          if (!(await getCollectionRules(tx, organizationId)).transfersEnabled) {
            throw new HttpError(409, 'La carga de transferencias está apagada. Prendela en Configuración > Reglas de cobro.', { code: 'TRANSFERS_DISABLED' });
          }
          return addTransfers(tx, organizationId, transfers);
        });
        services?.wakeWorker();
        return result;
      },
      { status: 201 },
    ),
  );
  router.post(
    '/transfers/:id/confirm',
    tenantRoute(auth, 'transfers.reconcile', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      const input = parseWith(confirmation, req.body);
      return run(async (tx) => confirmTransfer(tx, organizationId, id, input, await userId(tx)));
    }),
  );
  router.post(
    '/transfers/:id/discard',
    tenantRoute(auth, 'transfers.reconcile', ({ req, organizationId, run, userId }) => {
      const id = parseUuid(req.params.id, 'id');
      return run(async (tx) => discardTransfer(tx, organizationId, id, await userId(tx)));
    }),
  );
  router.get('/ai/metrics', tenantRoute(auth, 'club.settings', ({ organizationId, run }) => run((tx) => aiMetrics(tx, organizationId))));
  return router;
}
