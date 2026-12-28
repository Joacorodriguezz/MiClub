import type { DiscountRuleKind, DiscountValueType, SiblingScope } from '@prisma/client';
import type { TenantTransaction } from '../../infrastructure/database/tenant';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { formatDateOnly, parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { audit } from '../audit/audit.service';
import { requireDiscipline } from '../sports/sports.service';
import { ALL_MONTHS } from './billing-months';

/**
 * Configuración de cobranza de las disciplinas: precios por tipo de socio y disciplina con
 * vigencia y meses de cobro, reglas de descuento, becas y acumulación. Todo cambio queda
 * auditado y rige para emisiones futuras: los cargos ya emitidos conservan su foto.
 */

/** Meses de cobro: enteros de 1 a 12, sin repetir. `null` = todo el año. */
export function normalizeMonths(months: readonly number[] | null | undefined): number[] | null {
  if (!months) return null;
  const unique = [...new Set(months)].sort((a, b) => a - b);
  if (unique.length === 0 || unique.some((m) => !Number.isInteger(m) || m < 1 || m > 12)) {
    throw badRequest('Meses que se cobran: elegí al menos uno, de enero a diciembre');
  }
  return unique.length === 12 ? null : unique;
}

export const monthsOf = (stored: readonly number[] | null | undefined): number[] =>
  stored && stored.length > 0 ? [...stored] : [...ALL_MONTHS];

/** Precio de una disciplina para un tipo de socio. Una fila nueva por cambio: la historia no se pisa. */
export async function setDisciplinePrice(
  tx: TenantTransaction,
  organizationId: string,
  input: { categoryId: string; disciplineId: string; amountCents: bigint; validFrom?: Date | null; months?: number[] | null },
  userId: string,
) {
  await requireDiscipline(tx, organizationId, input.disciplineId);
  const category = await tx.category.findFirst({ where: { organizationId, id: input.categoryId, deletedAt: null } });
  if (!category) throw badRequest('La categoría no existe en este club');
  const months = normalizeMonths(input.months);
  const price = await tx.categoryPrice.create({
    data: {
      organizationId, categoryId: input.categoryId, disciplineId: input.disciplineId, amountCents: input.amountCents,
      validFrom: input.validFrom ?? parseDateOnly(todayInArgentina(), 'validFrom'), createdByUserId: userId,
      ...(months ? { billingMonths: months } : {}),
    },
  });
  await audit(tx, organizationId, { userId, entity: 'category', entityId: input.categoryId, action: 'set-discipline-price', after: price });
  return price;
}

/** Precios de una disciplina: la historia completa por tipo de socio, y cuál rige hoy. */
export async function listDisciplinePrices(tx: TenantTransaction, organizationId: string, disciplineId: string) {
  await requireDiscipline(tx, organizationId, disciplineId);
  const today = todayInArgentina();
  const [rows, categories] = await Promise.all([
    tx.categoryPrice.findMany({
      where: { organizationId, disciplineId },
      orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }],
    }),
    tx.category.findMany({ where: { organizationId, deletedAt: null }, orderBy: { name: 'asc' } }),
  ]);
  return categories.map((c) => {
    const prices = rows.filter((r) => r.categoryId === c.id);
    const current = prices.find((p) => formatDateOnly(p.validFrom) <= today) ?? null;
    return {
      categoryId: c.id,
      categoryName: c.name,
      currentPriceCents: current?.amountCents ?? null,
      currentMonths: current ? monthsOf(current.billingMonths) : null,
      prices: prices.map((p) => ({
        id: p.id, amountCents: p.amountCents, validFrom: formatDateOnly(p.validFrom), months: monthsOf(p.billingMonths),
      })),
    };
  });
}

// --- Descuentos ------------------------------------------------------------------------------

export interface DiscountRuleInput {
  valueType: DiscountValueType;
  /** Puntos básicos (1000 = 10 %). Solo con `PERCENT`. */
  percentBp?: number | null;
  /** Centavos. Solo con `FIXED`. */
  fixedCents?: bigint | null;
  /** Solo con `SIBLING`. */
  siblingScope?: SiblingScope | null;
  active?: boolean;
}

export function assertDiscountValue(input: { valueType: DiscountValueType; percentBp?: number | null; fixedCents?: bigint | null }) {
  if (input.valueType === 'PERCENT') {
    if (!input.percentBp || input.percentBp < 1 || input.percentBp > 10000 || input.fixedCents) {
      throw badRequest('Porcentaje: tiene que estar entre 0,01 % y 100 %, y no se combina con un importe fijo');
    }
  } else if (!input.fixedCents || input.fixedCents <= 0n || input.percentBp) {
    throw badRequest('Importe fijo: tiene que ser mayor que cero, y no se combina con un porcentaje');
  }
}

const serializeRule = (r: {
  id: string; kind: DiscountRuleKind; valueType: DiscountValueType; percentBp: number | null; fixedCents: bigint | null;
  siblingScope: SiblingScope | null; active: boolean;
}) => ({
  id: r.id, kind: r.kind, valueType: r.valueType, percentBp: r.percentBp, fixedCents: r.fixedCents,
  siblingScope: r.siblingScope, active: r.active,
});

/** Crea o reemplaza la regla de un tipo (una por tipo y club). Auditado; no toca cargos emitidos. */
export async function upsertDiscountRule(
  tx: TenantTransaction,
  organizationId: string,
  kind: DiscountRuleKind,
  input: DiscountRuleInput,
  userId: string,
) {
  assertDiscountValue(input);
  if (kind === 'SIBLING' && !input.siblingScope) throw badRequest('Precio hermano: elegí a quién alcanza');
  if (kind !== 'SIBLING' && input.siblingScope) throw badRequest('A quién alcanza: solo corresponde al precio hermano');
  const data = {
    valueType: input.valueType,
    percentBp: input.valueType === 'PERCENT' ? input.percentBp! : null,
    fixedCents: input.valueType === 'FIXED' ? input.fixedCents! : null,
    siblingScope: kind === 'SIBLING' ? input.siblingScope! : null,
    active: input.active ?? true,
    updatedByUserId: userId,
  };
  const before = await tx.discountRule.findFirst({ where: { organizationId, kind } });
  const after = before
    ? await tx.discountRule.update({ where: { organizationId_id: { organizationId, id: before.id } }, data })
    : await tx.discountRule.create({ data: { organizationId, kind, ...data } });
  await audit(tx, organizationId, {
    userId, entity: 'discount_rule', entityId: after.id, action: before ? 'update' : 'create', before: before ?? undefined, after,
  });
  return serializeRule(after);
}

export async function setStackDiscounts(tx: TenantTransaction, organizationId: string, stack: boolean, userId: string) {
  const before = await tx.billingSettings.findUnique({ where: { organizationId } });
  const after = await tx.billingSettings.upsert({
    where: { organizationId },
    create: { organizationId, stackDiscounts: stack, updatedByUserId: userId },
    update: { stackDiscounts: stack, updatedByUserId: userId },
  });
  await audit(tx, organizationId, {
    userId, entity: 'billing_settings', entityId: organizationId, action: 'update', before: before ?? undefined, after,
  });
  return { stackDiscounts: after.stackDiscounts };
}

export async function getDiscountConfig(tx: TenantTransaction, organizationId: string) {
  const [rules, settings, scholarships] = await Promise.all([
    tx.discountRule.findMany({ where: { organizationId }, orderBy: { kind: 'asc' } }),
    tx.billingSettings.findUnique({ where: { organizationId } }),
    tx.scholarship.findMany({
      where: { organizationId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      include: { person: { select: { firstName: true, lastName: true } }, discipline: { select: { name: true } } },
    }),
  ]);
  return {
    stackDiscounts: settings?.stackDiscounts ?? false,
    rules: rules.map(serializeRule),
    scholarships: scholarships.map((s) => ({
      id: s.id, personId: s.personId, personName: `${s.person.lastName}, ${s.person.firstName}`,
      disciplineId: s.disciplineId, disciplineName: s.discipline?.name ?? null,
      valueType: s.valueType, percentBp: s.percentBp, fixedCents: s.fixedCents,
      validFrom: formatDateOnly(s.validFrom), validTo: s.validTo && formatDateOnly(s.validTo), reason: s.reason,
    })),
  };
}

/** Beca total (100 %) o parcial. Sin disciplina, alcanza todos los cargos del socio. */
export async function grantScholarship(
  tx: TenantTransaction,
  organizationId: string,
  personId: string,
  input: {
    disciplineId?: string | null; valueType: DiscountValueType; percentBp?: number | null; fixedCents?: bigint | null;
    validFrom?: Date | null; validTo?: Date | null; reason: string;
  },
  userId: string,
) {
  assertDiscountValue(input);
  const person = await tx.person.findFirst({ where: { organizationId, id: personId } });
  if (!person) throw notFound('Socio inexistente');
  if (input.disciplineId) await requireDiscipline(tx, organizationId, input.disciplineId);
  const validFrom = input.validFrom ?? parseDateOnly(todayInArgentina(), 'validFrom');
  if (input.validTo && input.validTo < validFrom) throw badRequest('La fecha de fin no puede ser anterior a la de inicio');
  const scholarship = await tx.scholarship.create({
    data: {
      organizationId, personId, disciplineId: input.disciplineId ?? null, valueType: input.valueType,
      percentBp: input.valueType === 'PERCENT' ? input.percentBp! : null,
      fixedCents: input.valueType === 'FIXED' ? input.fixedCents! : null,
      validFrom, validTo: input.validTo ?? null, reason: input.reason, createdByUserId: userId,
    },
  });
  await audit(tx, organizationId, { userId, entity: 'scholarship', entityId: scholarship.id, action: 'create', after: scholarship });
  return { id: scholarship.id };
}

/** Revoca una beca: rige para las emisiones siguientes y no cambia los cargos ya emitidos. */
export async function revokeScholarship(tx: TenantTransaction, organizationId: string, id: string, userId: string) {
  const before = await tx.scholarship.findFirst({ where: { organizationId, id } });
  if (!before) throw notFound('Beca inexistente');
  if (before.revokedAt) throw conflict('La beca ya está revocada');
  const after = await tx.scholarship.update({
    where: { organizationId_id: { organizationId, id } },
    data: { revokedAt: new Date(), revokedByUserId: userId },
  });
  await audit(tx, organizationId, { userId, entity: 'scholarship', entityId: id, action: 'revoke', before, after });
}
