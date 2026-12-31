import { createHash, randomUUID } from 'node:crypto';
import type { ImportBatch } from '@prisma/client';
import type { Services } from '../../config/services';
import { analyzeAfterBulk } from '../../infrastructure/database/stats';
import { type TenantTransaction, withTenant } from '../../infrastructure/database/tenant';
import { enqueue } from '../../infrastructure/jobs/queue';
import { badRequest, conflict, notFound } from '../../shared/errors/http-error';
import { parseDateOnly, todayInArgentina } from '../../shared/utils/dates';
import { normalizeDni, normalizeText } from '../../shared/utils/text';
import { runAiTask } from '../ai/ai.service';
import { audit, toJson } from '../audit/audit.service';
import type { Sheet } from './file';
import {
  applyPlan, buildSample, correctionKey, type ImportPreview, type Plan, PLAN_PROMPT, planProblem, planSchema, rulesPlan,
} from './plan';

const NOTICES = {
  disabled: 'La lectura asistida por IA no está activa. Usamos reglas: revisá las columnas.',
  budget: 'El club llegó al límite mensual de IA. Usamos reglas: revisá las columnas.',
  invalid: 'La IA no pudo interpretar el archivo. Usamos reglas: revisá las columnas.',
  error: 'La IA no respondió. Usamos reglas: revisá las columnas.',
} as const;

const sheetsOf = (batch: ImportBatch) => batch.rows as unknown as Sheet[];
const planOf = (batch: ImportBatch) => batch.plan as unknown as Plan;
const correctionsOf = (batch: ImportBatch) => (batch.dniCorrections ?? {}) as Record<string, string>;

export async function findBatch(tx: TenantTransaction, organizationId: string, id: string): Promise<ImportBatch> {
  const batch = await tx.importBatch.findFirst({ where: { organizationId, id } });
  if (!batch) throw notFound('Importación inexistente');
  return batch;
}

/** Guarda el archivo con el plan por reglas y, si hay IA, encola el análisis. */
export async function createBatch(
  tx: TenantTransaction,
  services: Services,
  organizationId: string,
  input: { fileName: string; sheets: Sheet[] },
  userId: string,
): Promise<ImportBatch> {
  const batch = await tx.importBatch.create({
    data: {
      organizationId, fileName: input.fileName, rows: toJson(input.sheets), plan: toJson(rulesPlan(input.sheets)),
      planSource: 'rules', status: services.ai ? 'ANALYZING' : 'READY', notice: services.ai ? null : NOTICES.disabled,
      createdByUserId: userId,
    },
  });
  if (services.ai) {
    await enqueue(tx, organizationId, { type: 'imports.analyze', payload: { id: batch.id }, dedupeKey: `import:${batch.id}` });
  }
  return batch;
}

/** Trabajo `imports.analyze`. Si la IA falla queda el plan por reglas, con un aviso. */
export async function analyzeBatch(services: Services, organizationId: string, id: string): Promise<void> {
  const batch = await withTenant(organizationId, (tx) => findBatch(tx, organizationId, id), services.client);
  if (batch.status !== 'ANALYZING') return;
  const sheets = sheetsOf(batch);
  const result = await runAiTask(services.client, services.ai, organizationId, 'import-plan', {
    system: PLAN_PROMPT, input: buildSample(sheets), schema: planSchema,
  });
  const usable = result.ok && planProblem(result.value, sheets) === null;
  await withTenant(organizationId, (tx) =>
    // Solo si nadie lo tocó mientras tanto: lo que corrigió una persona manda.
    tx.importBatch.updateMany({
      where: { id, organizationId, status: 'ANALYZING' },
      data: usable
        ? { status: 'READY', plan: toJson(result.value), planSource: 'ai' }
        : { status: 'READY', notice: NOTICES[result.ok ? 'invalid' : result.reason] },
    }), services.client);
}

export async function previewBatch(tx: TenantTransaction, organizationId: string, batch: ImportBatch) {
  const sheets = sheetsOf(batch);
  const plan = planOf(batch);
  const problem = batch.status === 'CONFIRMED' ? null : planProblem(plan, sheets);
  const base = {
    id: batch.id, fileName: batch.fileName, status: batch.status, plan, planSource: batch.planSource,
    notice: batch.notice, report: batch.report, problem,
    sheets: sheets.map((s) => ({ name: s.name, rowCount: s.rows.length, head: s.rows.slice(0, 8) })),
  };
  if (batch.status === 'CONFIRMED' || problem) return { ...base, preview: null };
  const preview = applyPlan(sheets, plan, await existingDnis(tx, organizationId), todayInArgentina(), correctionsOf(batch));
  return { ...base, preview: { ...preview, version: versionOf(plan, preview) } };
}

/**
 * Identifica exactamente lo que se mostró, incluida la hoja y el mapeo con el que se leyó: se corrige y se confirma
 * sobre esa versión o no se hace nada.
 */
const versionOf = (plan: Plan, preview: ImportPreview) =>
  createHash('sha256').update(JSON.stringify([correctionKey(plan, 0), preview])).digest('hex').slice(0, 32);

const stale = () => conflict('El padrón cambió desde la previsualización. Revisala de nuevo antes de continuar');

/** Serializa las ediciones de una importación entre sí y con su confirmación. */
const lockBatch = (tx: TenantTransaction, organizationId: string, id: string) =>
  tx.$queryRaw`SELECT id FROM import_batches WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;

async function existingDnis(tx: TenantTransaction, organizationId: string): Promise<Set<string>> {
  const rows = await tx.person.findMany({
    where: { organizationId, dni: { not: null }, status: { not: 'INACTIVE' } }, select: { dni: true },
  });
  // Normalizados también al leer: pueden quedar valores viejos con ceros adelante.
  return new Set(rows.map((r) => normalizeDni(r.dni) ?? r.dni!));
}

/** Una persona corrigió el plan. */
export async function correctPlan(tx: TenantTransaction, organizationId: string, id: string, plan: Plan) {
  await lockBatch(tx, organizationId, id);
  const batch = await findBatch(tx, organizationId, id);
  if (batch.status === 'CONFIRMED') throw conflict('La importación ya se confirmó');
  const problem = planProblem(plan, sheetsOf(batch));
  if (problem) throw badRequest(problem);
  const before = new Map(planOf(batch).columns.map((c) => [c.index, c.field]));
  const changed = plan.columns.filter((c) => (before.get(c.index) ?? 'ignore') !== c.field).length;
  const corrected = Number((batch.report as { correctedColumns?: number } | null)?.correctedColumns ?? 0) + changed;
  return tx.importBatch.update({
    where: { id, organizationId }, data: { plan: toJson(plan), status: 'READY', report: { correctedColumns: corrected } },
  });
}

/**
 * Una persona corrige el DNI de una fila del archivo. Vacío deshace la corrección. `version` es la de la
 * previsualización que miraba: si otra persona cambió la hoja o el mapeo, el número de fila ya es de otra gente.
 */
export async function correctRowDni(
  tx: TenantTransaction, organizationId: string, id: string, row: number, dni: string, version: string,
) {
  await lockBatch(tx, organizationId, id);
const batch = await findBatch(tx, organizationId, id);
  if (batch.status === 'CONFIRMED') throw conflict('La importación ya se confirmó');
  // Se compara con el bloqueo tomado: lo que se vea acá es lo que se va a corregir.
  const { preview, problem } = await previewBatch(tx, organizationId, batch);
  if (!preview) throw badRequest(problem ?? 'La importación no está lista');
  if (version !== preview.version) throw stale();
  if (!sheetsOf(batch)[planOf(batch).sheet]?.rows[row]) throw badRequest('La fila no existe');
  const corrections = { ...correctionsOf(batch) };
  const key = correctionKey(planOf(batch), row);
  if (dni.trim()) corrections[key] = dni.trim();
  else delete corrections[key];
  return tx.importBatch.update({ where: { id, organizationId }, data: { dniCorrections: corrections } });
}

/**
 * Da de alta lo que se ve en la previsualización. Las filas excluidas no entran y los
 * grupos separados quedan como cuentas individuales. Todo o nada.
 */
export async function confirmBatch(
  tx: TenantTransaction,
  organizationId: string,
  id: string,
  input: { excludedRows: number[]; joinGroups: number[]; expectedPeople: number; version: string },
  userId: string,
) {
  await lockBatch(tx, organizationId, id);
const batch = await findBatch(tx, organizationId, id);
  if (batch.status === 'CONFIRMED') throw conflict('La importación ya se confirmó');
  const { preview, problem } = await previewBatch(tx, organizationId, batch);
  if (!preview) throw badRequest(problem ?? 'La importación no está lista');
  if (input.version !== preview.version) throw stale();
  const excluded = new Set(input.excludedRows);
  // Cada fila es un socio con su cuenta. Compartirla es una elección: solo se juntan los grupos que se marcaron.
  const join = new Set(input.joinGroups);
  const people = preview.people.filter((p) => !excluded.has(p.row));
  if (people.length === 0) throw badRequest('No hay socios para importar');
  if (people.length !== input.expectedPeople) throw stale();

  const categories = new Map(
    (await tx.category.findMany({ where: { organizationId, deletedAt: null } })).map((c) => [normalizeText(c.name), c.id]),
  );
  const newCategories = [...new Set(people.map((p) => p.category))].filter((name) => !categories.has(normalizeText(name)));
  for (const name of newCategories) {
    const category = await tx.category.create({ data: { organizationId, name } });
    categories.set(normalizeText(name), category.id);
  }

  const accounts = new Map<string, { id: string; organizationId: string; name: string; phone: string | null; email: string | null }>();
  const today = todayInArgentina();
  const rows = people.map((p) => {
    const key = join.has(p.group) ? `group:${p.group}` : `row:${p.row}`;
    let account = accounts.get(key);
    if (!account) {
      account = { id: randomUUID(), organizationId, name: `${p.lastName}, ${p.firstName}`, phone: null, email: null };
      accounts.set(key, account);
    } else if (!account.name.startsWith('Familia ')) account.name = preview.groups[p.group]!.name;
    account.phone ??= p.phone;
    account.email ??= p.email;
    return {
      organizationId, accountId: account.id, categoryId: categories.get(normalizeText(p.category))!,
      firstName: p.firstName, lastName: p.lastName, dni: p.dni,
      birthDate: p.birthDate ? parseDateOnly(p.birthDate, 'birthDate') : null,
      joinedOn: parseDateOnly(p.joinedOn ?? today, 'joinedOn'),
      status: p.suspended ? ('SUSPENDED' as const) : ('ACTIVE' as const),
    };
  });
  await tx.account.createMany({ data: [...accounts.values()] });
  await tx.person.createMany({ data: rows });
  // Una importación masiva deja las tablas sin estadísticas hasta el próximo autovacuum.
  await analyzeAfterBulk(tx, rows.length);

  const report = {
    correctedColumns: Number((batch.report as { correctedColumns?: number } | null)?.correctedColumns ?? 0),
    people: rows.length, accounts: accounts.size, newCategories,
    excludedByUser: preview.people.length - people.length,
    // Sin el contenido de la fila: son datos de personas que no entraron.
    discarded: preview.discarded.map(({ row, reason }) => ({ row: row + 1, reason })),
    // Socios que quedaron afuera por el DNI: hay que cargarlos aparte.
    pendingCount: preview.pending.length,
    pending: preview.pending.map(({ row, reason }) => ({ row: row + 1, reason })),
  };
  await tx.importBatch.update({
    where: { id, organizationId }, data: { status: 'CONFIRMED', confirmedAt: new Date(), rows: [], dniCorrections: {}, report },
  });
  await audit(tx, organizationId, { userId, entity: 'import', entityId: id, action: 'confirm', after: report });
  return report;
}
