import { Router } from 'express';
import type { SessionAuth } from '../../shared/types/session-auth';
import { HttpError } from '../../shared/errors/http-error';
import { tenantRoute } from '../../shared/http/routes';
import { cardDetails } from './card-status';

/** La misma respuesta para un código que no existe, uno de otro club y alguien que no es del equipo. */
export const cardNotFound = () => new HttpError(404, 'Este carnet no corresponde a un socio de tu club');

/** El código llega del QR sin guiones; también se acepta con guiones. Null si no tiene forma de código. */
export function parseCardCode(value: unknown): string | null {
  const hex = typeof value === 'string' ? value.replaceAll('-', '').toLowerCase() : '';
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;
}

/**
 * Verificación del carnet: la persona del equipo abre con la cámara la dirección del QR.
 * Es `staff` a propósito: el dueño decidió que alcance con ser del equipo, sin permiso puntual. Por eso responde lo
 * mínimo (nombre, tipo de socio, deporte y categoría, si está al día, si la familia debe algo que no se sabe de quién es, y si vale) y nunca montos, DNI, teléfono ni ids.
 */
export function createCardsRouter(auth?: SessionAuth): Router {
  const router = Router();
  router.get(
    '/cards/:code',
    tenantRoute(auth, 'staff', async ({ req, organizationId, run }) => {
      const cardCode = parseCardCode(req.params.code);
      if (!cardCode) throw cardNotFound();
      return run(async (tx) => {
        const person = await tx.person.findFirst({
          where: { organizationId, cardCode, status: { not: 'INACTIVE' } },
          select: { firstName: true, lastName: true, id: true, status: true, category: { select: { name: true } } },
        });
        if (!person) throw cardNotFound();
        // «Al día» es de esta persona, no de la familia: a un chico no lo marca la cuota de un hermano.
        const { upToDate, familyDebt, sports } = (await cardDetails(tx, organizationId, [person.id])).get(person.id)!;
        const club = await tx.organization.findFirstOrThrow({ where: { id: organizationId }, select: { cardValidWithDebt: true } });
        return {
          firstName: person.firstName, lastName: person.lastName, categoryName: person.category.name,
          sports,
          suspended: person.status === 'SUSPENDED', upToDate, familyDebt,
          // Lo decide el club en su configuración: por defecto, con cuotas vencidas vale igual.
          valid: upToDate || club.cardValidWithDebt,
        };
      });
    }, { outsider: cardNotFound }),
  );
  return router;
}
