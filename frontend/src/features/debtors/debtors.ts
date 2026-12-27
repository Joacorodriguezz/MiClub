import type { DebtorFamily } from '../../shared/types/api';
import { shortDay } from '../../shared/utils/format.ts';

/** Filtros de deudores. Viven en la dirección: se pueden compartir, y al volver de una ficha siguen puestos. */
export const FILTERS = ['disciplina', 'categoria', 'nacio', 'meses', 'aviso'] as const;
export type FilterName = (typeof FILTERS)[number] | 'orden' | 'buscar';

export const NOTICES = { sin: ['unnoticed', 'Sin avisar'], avisada: ['noticed', 'Ya avisadas'], promesa: ['promise-overdue', 'Promesa vencida'], sintel: ['no-phone', 'Sin teléfono'] } as const;
export const SORTS = { deuda: ['debt', 'Mayor deuda'], meses: ['months', 'Más meses'], antigua: ['oldest', 'Deuda más vieja'], nombre: ['name', 'Apellido'] } as const;
export const MONTHS_OWED = { 1: '1 mes', 2: '2 meses', 3: '3 meses', 4: '4 o más' } as const;
/** Inscripto en una disciplina pero sin categoría en la temporada. */
export const UNCATEGORIZED = 'sin';

/** De los filtros de la pantalla a la consulta de la API. Lo que no se entiende se ignora: la dirección la puede escribir cualquiera. */
export function debtorQuery(params: URLSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  const get = (name: FilterName) => params.get(name)?.trim() ?? '';
  if (get('buscar')) query.set('search', get('buscar').slice(0, 100));
  if (/^[0-9a-f-]{36}$/i.test(get('disciplina'))) query.set('disciplineId', get('disciplina'));
  const category = get('categoria');
  if (category === UNCATEGORIZED) query.set('uncategorized', 'true');
  else if (/^[0-9a-f-]{36}\|.+$/i.test(category)) {
    query.set('leagueId', category.slice(0, 36));
    query.set('category', category.slice(37));
  }
  if (/^(19|20)\d\d$/.test(get('nacio'))) query.set('birthYear', get('nacio'));
  if (/^[1-4]$/.test(get('meses'))) {
    query.set('minMonthsOwed', get('meses'));
    if (get('meses') !== '4') query.set('maxMonthsOwed', get('meses'));
  }
  const notice = Object.hasOwn(NOTICES, get('aviso')) ? NOTICES[get('aviso') as keyof typeof NOTICES] : null;
  if (notice) query.set('notice', notice[0]);
  const sort = Object.hasOwn(SORTS, get('orden')) ? SORTS[get('orden') as keyof typeof SORTS] : null;
  if (sort && sort[0] !== 'debt') query.set('sort', sort[0]);
  return query;
}

export interface DebtorRow { personId: string | null; name: string; detail: string; amountCents: number; tira: string; monthsOwed: number }

/** Un renglón por integrante que debe, y uno más por lo que se cobra a la familia entera (cuota sin socio, matrícula). */
export function debtorRows(family: DebtorFamily): DebtorRow[] {
  const owing = family.members.filter((m) => m.overdueCents > 0);
  const rest = family.overdueCents - owing.reduce((sum, m) => sum + m.overdueCents, 0);
  const alone = owing.length + (rest > 0 ? 1 : 0) === 1;
  const rows: DebtorRow[] = owing.map((m) => ({
    personId: m.personId,
    name: alone ? m.name : m.name.split(', ').at(-1)!,
    detail: m.enrollments.filter((e) => e.active).map((e) => (e.category ? `${e.disciplineName} ${e.category}` : e.disciplineName)).join(', ') || 'Cuota social',
    amountCents: m.overdueCents, tira: m.tira, monthsOwed: m.monthsOwed,
  }));
  if (rest > 0) {
    rows.push({
      personId: null, name: alone ? family.name : 'De toda la familia',
      detail: alone ? family.members.map((m) => m.name.split(', ').at(-1)).join(', ') : 'Cuota o cargo sin socio',
      amountCents: rest, tira: family.accountTira ?? '', monthsOwed: alone ? family.monthsOwed : 0,
    });
  }
  return rows;
}

/** En qué está la cobranza con esta familia, en una línea. Vacío si nadie le avisó todavía. */
export function collectionNote(family: Pick<DebtorFamily, 'hasPhone' | 'noticed' | 'lastNotice' | 'promise'>): string {
  if (family.promise?.status === 'OVERDUE') return `Prometió pagar el ${shortDay(family.promise.promisedOn)} y no pagó`;
  if (family.promise?.status === 'PENDING') return `Prometió pagar el ${shortDay(family.promise.promisedOn)}`;
  if (family.noticed && family.lastNotice) return `Avisada el ${shortDay(family.lastNotice.at)}`;
  return family.hasPhone ? '' : 'Sin teléfono';
}
