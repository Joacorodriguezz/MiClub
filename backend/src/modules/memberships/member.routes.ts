import { Router } from 'express';
import { z } from 'zod';
import type { Services } from '../../config/services';
import { listAdvances } from '../finance/advances';
import { receiptLines } from '../payments/receipt';
import { bonusesByPayment, freeCredit } from '../payments/receipt-extras';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { HttpError, notFound } from '../../shared/errors/http-error';
import { asyncHandler } from '../../shared/http/async-handler';
import { serialize } from '../../shared/http/routes';
import type { SessionAuth } from '../../shared/types/session-auth';
import { advanceList } from '../../shared/validation/advance';
import { parseWith, uuid } from '../../shared/validation/body';
import { parseUuid } from '../../shared/validation/ids';
import { advanceOptions } from '../finance/advances.service';
import { memberAdvance } from '../payments/public-view';
import { getAccountStatement } from '../finance/ledger.service';
import { getAccountLibreta, getPersonLibreta, yearQuery } from '../finance/libreta.service';
import { getTransferDetails } from '../organizations/transfer-details';
import { startAccountCheckout } from '../payments/checkout.service';
import { activeMethod, activePaymentMethod } from '../payments/connection.service';
import { getIntentResult } from '../payments/intent-result';
import { cardDetails } from './card-status';
import { authenticate } from '../auth/authenticate';
import { getMember, requireMember } from '../auth/requireMember';
import { sendAuthError } from '../auth/requireTenant';

const checkout = z.object({ chargeIds: z.array(uuid).min(1).max(200).optional(), advance: advanceList.optional() });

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
      // El socio no lee la tabla de conexiones: del medio de cobro solo sale el nombre y si está listo.
      const paymentMethod = services ? await activePaymentMethod(services, member.organizationId) : null;
      res.json(serialize({ ...result, paymentMethod }));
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
        totals: {
          debtCents: s.totals.debtCents, overdueCents: s.totals.overdueCents, creditCents: s.totals.creditCents,
          advanceCents: s.totals.advanceCents,
        },
        advances: s.advances.map(memberAdvance),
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
      const { payments, applied, advances } = await member.run(async (tx) => ({
        payments: (await statementOf(tx, member.organizationId, accountId)).payments,
        // Lo reservado para cuotas adelantadas no está «a favor».
        advances: await listAdvances(tx, member.organizationId, { accountId }),
        // A qué cuotas se aplicó cada pago: es lo que hace útil a un recibo.
        applied: await tx.paymentAllocation.findMany({
          where: { organizationId: member.organizationId, payment: { accountId } },
          orderBy: { createdAt: 'asc' },
          select: { paymentId: true, chargeId: true, amountCents: true, charge: { select: { concept: true } } },
        }),
      }));
      // Solo los pagos que la política ya le dejó ver.
      const bonuses = await withTenant(
        member.organizationId, (tx) => bonusesByPayment(tx, member.organizationId, payments.map((p) => p.id)), auth!.runtimeClient,
      );
      res.json(serialize({
        payments: payments.map((p) => {
          const lines = receiptLines(applied.filter((a) => a.paymentId === p.id));
          const extras = { advances: advances.filter((a) => a.paymentId === p.id), refundedCents: p.refundedCents };
          return {
            ...publicPayment(p), applied: lines, refundedCents: p.refundedCents, creditCents: freeCredit(p, lines, extras),
            advances: extras.advances.map(memberAdvance), bonuses: p.reversal ? [] : bonuses.get(p.id) ?? [],
          };
        }),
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

  /** Las cuotas que la cuenta puede adelantar, con su precio. */
  router.get(
    '/me/accounts/:accountId/advance-options',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      if (!services) throw new HttpError(503, 'Servicio no configurado');
      const accountId = parseUuid(req.params.accountId, 'accountId');
      // Primero se comprueba, como socio y con RLS, que la cuenta es suya. El precio lo calcula el club
      // (el socio no lee precios ni becas) y solo sale el importe.
      await member.run((tx) => statementOf(tx, member.organizationId, accountId));
      res.json(serialize(await withTenant(
        member.organizationId, (tx) => advanceOptions(tx, member.organizationId, accountId), services.client,
      )));
    }),
  );

  /**
   * Carnets de la familia. El código es aleatorio y no dice nada por sí mismo; el carnet se muestra aunque haya deuda.
   * `valid` es falso solo si el club decidió que con cuotas vencidas no vale, así nadie se entera recién en la puerta.
   * La otra punta (alguien del equipo lo escanea) está en `cards.routes.ts`.
   */
  router.get(
    '/me/cards',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const people = await member.run((tx) =>
        tx.person.findMany({
          where: { organizationId: member.organizationId, status: { not: 'INACTIVE' } },
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
          select: {
            id: true, firstName: true, lastName: true, status: true, accountId: true, cardCode: true,
            category: { select: { name: true } },
          },
        }));
      // La categoría sale de la fecha de nacimiento, que el rol del socio no lee: se calcula como club y solo para
      // las personas que la consulta de arriba ya le dejó ver.
      const { details, validWithDebt } = await withTenant(member.organizationId, async (tx) => ({
        details: await cardDetails(tx, member.organizationId, people.map((p) => p.id)),
        validWithDebt: (await tx.organization.findFirstOrThrow({ where: { id: member.organizationId }, select: { cardValidWithDebt: true } })).cardValidWithDebt,
      }), auth!.runtimeClient);
      res.json({
        cards: people.map(({ category, id, cardCode, ...p }) => ({
          ...p, personId: id, code: cardCode, categoryName: category.name,
          sports: details.get(id)?.sports ?? [], valid: validWithDebt || (details.get(id)?.upToDate ?? false),
        })),
      });
    }),
  );

  /**
   * Cómo puede pagar: online, si el club conectó un medio, y a dónde transferir. Son datos del club, no de la persona:
   * se leen como club, después de que `guard` comprobó que tiene un vínculo vigente ahí.
   */
  router.get(
    '/me/payment-options',
    guard,
    asyncHandler(async (req, res) => {
      const { organizationId } = getMember(req);
      res.json(await withTenant(organizationId, async (tx) => ({
        paymentMethod: services ? await activeMethod(tx, services, organizationId) : null,
        transfer: await getTransferDetails(tx, organizationId),
      }), auth!.runtimeClient));
    }),
  );

  /** Cómo terminó un pago iniciado desde la app: si ya se acreditó, con su recibo. */
  router.get(
    '/me/accounts/:accountId/checkout/:intentId',
    guard,
    asyncHandler(async (req, res) => {
      const member = getMember(req);
      const accountId = parseUuid(req.params.accountId, 'accountId');
      const intentId = parseUuid(req.params.intentId, 'intentId');
      // Primero se comprueba, como socio y con RLS, que la cuenta es suya.
      const visible = await member.run((tx) => tx.account.findFirst({ where: { id: accountId }, select: { id: true } }));
      const result = visible && await withTenant(
        member.organizationId, (tx) => getIntentResult(tx, member.organizationId, accountId, intentId), auth!.runtimeClient,
      );
      if (!result) throw notFound('No encontrado');
      res.json(serialize(result));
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
      const { chargeIds, advance } = parseWith(checkout, req.body);
      // Primero se comprueba, como socio y con RLS, que la cuenta es suya.
      await member.run((tx) => statementOf(tx, member.organizationId, accountId));
      const result = await startAccountCheckout(
        services, member.organizationId, accountId, chargeIds,
        (intentId) => `${services.frontendUrl}/socio?volver=${intentId}`, advance,
      );
      res.json(result);
    }),
  );

  return router;
}

type Statement = Awaited<ReturnType<typeof getAccountStatement>>;

/** Solo lo que el socio necesita: sin ids internos de usuario ni notas del club. */
export const publicCharge = (c: Statement['charges'][number]) => ({
  id: c.id, personId: c.personId, concept: c.concept, dueDate: c.dueDate, period: c.period, amountCents: c.amountCents, adjustedCents: c.adjustedCents,
  paidCents: c.paidCents, outstandingCents: c.outstandingCents, overdue: c.overdue, status: c.status,
  // El motivo de una beca es una nota interna del club (p. ej. la situación familiar): el socio ve "Beca total" o
  // "Beca parcial (50 %)", no el texto que sigue a los dos puntos.
  adjustments: c.adjustments.map((a) => ({
    type: a.type, amountCents: a.amountCents, reason: a.kind === 'SCHOLARSHIP' ? a.reason.split(': ')[0]! : a.reason,
  })),
});

const publicPayment = (p: Statement['payments'][number]) => ({
  id: p.id, amountCents: p.amountCents, appliedCents: p.appliedCents, method: p.method, paidAt: p.paidAt,
  provider: p.provider, providerName: p.providerName,
  externalReference: p.externalReference, reversal: p.reversal ? { reason: p.reversal.reason } : null,
});
