import { Router } from 'express';
import { z } from 'zod';
import type { Services } from '../../config/services';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { HttpError, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { serialize } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { todayInArgentina } from '../../shared/utils/dates';
import { parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { getAccountStatement } from '../finance/ledger.service';
import { getAccountLibreta, getPersonLibreta, yearQuery } from '../finance/libreta.service';
import { startAccountCheckout } from '../payments/online.service';
import { authenticate } from '../auth/authenticate';
import { getMember, requireMember } from '../auth/requireMember';
import { sendAuthError } from '../auth/requireTenant';

const checkout = z.object({ chargeIds: z.array(uuid).min(1).max(200).optional() });

/**
 * La cuenta del socio: `/api/v1/me/...`, SOLO LECTURA sobre el ledger (el único camino de
 * escritura es iniciar un pago, que crea una intención y nunca toca cargos ni pagos).
 *
 * El aislamiento no está acá: lo hace la base (`withMember`, rol `miclub_member` y
 * políticas por club Y por cuenta vinculada). Un id ajeno por URL, por query o por body
 * responde 404 igual que uno inexistente, porque la fila directamente no existe para este rol.
 * No hay ninguna ruta que reciba un DNI o un mail y devuelva una persona.
 */
export function createMemberRouter(services: Services | undefined, auth?: SessionAuth): Router {
  const router = Router();
  const guard = requireMember(auth);

  /** Clubes donde la cuenta tiene un vínculo vigente. No lleva `X-Organization-Id`: todavía no eligió. */
  router.get(
    '/me/member-clubs',
    (req, res) => {
      authenticate(req, auth).then(async ({ authUserId }) => {
        const clubs = await auth!.runtimeClient.$queryRaw<{ id: string; name: string; color: string | null; secondaryColor: string | null }[]>`
          SELECT id, name, color, secondary_color AS "secondaryColor" FROM app_member_clubs(${authUserId}::uuid)`;
        res.json({ clubs });
      }).catch((error: unknown) => sendAuthError(res, error));
    },
  );

  /** Personas del padrón a las que está vinculado en este club. */
  router.get(
    '/me/people',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const links = await member.run((tx) =>
        tx.personUserLink.findMany({
          where: { revokedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { relation: true, person: { select: { id: true, firstName: true, lastName: true, accountId: true, status: true } } },
        }),
      );
      res.json({ people: links.map((l) => ({ ...l.person, relation: l.relation })) });
    }),
  );

  /** Cuentas visibles (con su grupo familiar) y lo que debe cada una. */
  router.get(
    '/me/accounts',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const result = await member.run(async (tx) => {
        const [club, accounts] = await Promise.all([
          tx.organization.findFirstOrThrow({ select: { id: true, name: true, color: true, secondaryColor: true } }),
          tx.account.findMany({
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
            select: {
              id: true, name: true,
              people: { orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], select: { id: true, firstName: true, lastName: true, status: true } },
            },
          }),
        ]);
        const withDebt = [];
        for (const account of accounts) {
          const { totals, status } = await getAccountStatement(tx, member.organizationId, account.id, undefined, 'member');
          withDebt.push({
            ...account, status,
            debtCents: totals.debtCents, overdueCents: totals.overdueCents, creditCents: totals.creditCents,
          });
        }
        return { club, accounts: withDebt };
      });
      res.json(serialize(result));
    }),
  );

  const statementOf = (tx: TenantTransaction, organizationId: string, accountId: string) =>
    tx.account.findFirst({ where: { id: accountId }, select: { id: true } }).then(async (visible) => {
      // La política no deja ver una cuenta ajena: 404, igual que una que no existe.
      if (!visible) throw notFound('No encontrado');
      return getAccountStatement(tx, organizationId, accountId, undefined, 'member');
    });

  router.get(
    '/me/accounts/:accountId/statement',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const s = await member.run((tx) => statementOf(tx, member.organizationId, accountId));
      res.json(serialize({
        status: s.status,
        totals: { debtCents: s.totals.debtCents, overdueCents: s.totals.overdueCents, creditCents: s.totals.creditCents },
        charges: s.charges.map(publicCharge),
        payments: s.payments.map(publicPayment),
      }));
    }),
  );

  router.get(
    '/me/accounts/:accountId/charges',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const s = await member.run((tx) => statementOf(tx, member.organizationId, accountId));
      res.json(serialize({ charges: s.charges.map(publicCharge) }));
    }),
  );

  router.get(
    '/me/accounts/:accountId/payments',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const { payments, applied } = await member.run(async (tx) => ({
        payments: (await statementOf(tx, member.organizationId, accountId)).payments,
        // A qué cuotas se aplicó cada pago: es lo que hace útil a un recibo.
        applied: await tx.paymentAllocation.findMany({
          where: { organizationId: member.organizationId, payment: { accountId } },
          orderBy: { createdAt: 'asc' },
          select: { paymentId: true, amountCents: true, charge: { select: { concept: true } } },
        }),
      }));
      res.json(serialize({
        payments: payments.map((p) => ({
          ...publicPayment(p),
          applied: applied.filter((a) => a.paymentId === p.id).map((a) => ({ concept: a.charge.concept, amountCents: a.amountCents })),
        })),
      }));
    }),
  );

  /**
   * Libreta anual de una persona de la familia y de toda la familia. Solo lectura y solo lo propio: el aislamiento lo
   * hace la base (club y cuenta vinculada), así que una persona de otra familia responde 404. No lleva notas del club.
   */
  router.get(
    '/me/people/:personId/libreta',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const personId = parseUuid(req.params.personId, 'personId');
      const { year } = parseWith(yearQuery, req.query);
      res.json(serialize(await member.run((tx) => getPersonLibreta(tx, member.organizationId, personId, { year }))));
    }),
  );

  router.get(
    '/me/accounts/:accountId/libreta',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const { year } = parseWith(yearQuery, req.query);
      res.json(serialize(await member.run((tx) => getAccountLibreta(tx, member.organizationId, accountId, { year }))));
    }),
  );

  /**
   * Carnets de la familia. El código es aleatorio y no dice nada por sí mismo; el carnet se muestra aunque haya deuda.
   * Falta la otra punta (alguien del club escanea y ve algo): no está hecha porque todavía no se definió qué muestra.
   * Cuando se haga va del lado del club, dentro de `withTenant`, para que un código de otro club no exista.
   */
  router.get(
    '/me/cards',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const today = new Date(`${todayInArgentina()}T00:00:00.000Z`);
      const people = await member.run((tx) =>
        tx.person.findMany({
          where: { organizationId: member.organizationId, status: { not: 'INACTIVE' } },
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
          select: {
            id: true, firstName: true, lastName: true, status: true, accountId: true, cardCode: true,
            category: { select: { name: true } },
            enrollments: {
              where: { startedOn: { lte: today }, OR: [{ endedOn: null }, { endedOn: { gte: today } }] },
              select: { discipline: { select: { name: true } } },
            },
          },
        }));
      res.json({
        cards: people.map(({ category, enrollments, id, cardCode, ...p }) => ({
          ...p, personId: id, code: cardCode, categoryName: category.name,
          disciplines: [...new Set(enrollments.map((e) => e.discipline.name))].sort((a, b) => a.localeCompare(b, 'es')),
        })),
      });
    }),
  );

  /** Inicia el pago de la cuenta propia reutilizando el flujo del link de pago. */
  router.post(
    '/me/accounts/:accountId/checkout',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      if (!services) throw new HttpError(503, 'Servicio no configurado');
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const { chargeIds } = parseWith(checkout, req.body);
      // Primero se comprueba, como socio y con RLS, que la cuenta es suya.
      await member.run((tx) => statementOf(tx, member.organizationId, accountId));
      const result = await startAccountCheckout(
        services, member.organizationId, accountId, chargeIds,
        (intentId) => `${services.frontendUrl}/socio?volver=${intentId}`,
      );
      res.json(result);
    }),
  );

  return router;
}

type Statement = Awaited<ReturnType<typeof getAccountStatement>>;

/** Solo lo que el socio necesita: sin ids internos de usuario ni notas del club. */
export const publicCharge = (c: Statement['charges'][number]) => ({
  id: c.id, concept: c.concept, dueDate: c.dueDate, period: c.period, amountCents: c.amountCents, adjustedCents: c.adjustedCents,
  paidCents: c.paidCents, outstandingCents: c.outstandingCents, overdue: c.overdue, status: c.status,
  // El motivo de una beca es una nota interna del club (p. ej. la situación familiar): el socio ve "Beca total" o
  // "Beca parcial (50 %)", no el texto que sigue a los dos puntos.
  adjustments: c.adjustments.map((a) => ({
    type: a.type, amountCents: a.amountCents, reason: a.kind === 'SCHOLARSHIP' ? a.reason.split(': ')[0]! : a.reason,
  })),
});

const publicPayment = (p: Statement['payments'][number]) => ({
  id: p.id, amountCents: p.amountCents, appliedCents: p.appliedCents, method: p.method, paidAt: p.paidAt,
  externalReference: p.externalReference, reversal: p.reversal ? { reason: p.reversal.reason } : null,
});
