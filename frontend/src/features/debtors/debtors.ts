import type { DebtorFamily } from '../../shared/types/api';
import { shortDay } from '../../shared/utils/format.ts';

/** Filtros de deudores. `meses` se elige en las pestañas. Viven en la dirección: se pueden compartir, y al volver de una ficha siguen puestos. */
export const FILTERS = ['disciplina', 'categoria', 'nacio', 'meses', 'aviso'] as const;
export type FilterName = (typeof FILTERS)[number] | 'orden' | 'buscar';

export const NOTICES = { sin: ['unnoticed', 'Sin avisar'], avisada: ['noticed', 'Ya avisadas'], promesa: ['promise-overdue', 'Promesa vencida'], sintel: ['no-phone', 'Sin teléfono'] } as const;
export const SORTS = { deuda: ['debt', 'Mayor deuda'], meses: ['months', 'Más meses'], antigua: ['oldest', 'Deuda más vieja'], nombre: ['name', 'Apellido'] } as const;
/** 0: solo debe cargos sin mes, como una matrícula. */
export const MONTHS_OWED = { 1: '1 mes', 2: '2 meses', 3: '3 meses', 4: '4 o más', 0: 'Otros cargos' } as const;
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
  if (get('meses') === '0') query.set('maxMonthsOwed', '0');
  else if (/^[1-4]$/.test(get('meses'))) {
    query.set('minMonthsOwed', get('meses'));
    if (get('meses') !== '4') query.set('maxMonthsOwed', get('meses'));
  }
  const notice = Object.hasOwn(NOTICES, get('aviso')) ? NOTICES[get('aviso') as keyof typeof NOTICES] : null;
  if (notice) query.set('notice', notice[0]);
  const sort = Object.hasOwn(SORTS, get('orden')) ? SORTS[get('orden') as keyof typeof SORTS] : null;
  if (sort && sort[0] !== 'debt') query.set('sort', sort[0]);
  return query;
}

/** «Familia Acosta» se lista como «Acosta»: así el apellido queda primero y se puede recorrer la columna. */
export const shortName = (name: string) => name.replace(/^familia\s+(?=\S)/i, '');

/** Los nombres de pila de los integrantes. */
export const firstNames = (members: { name: string }[]) => members.map((m) => m.name.split(', ').at(-1)).join(', ');

/** En qué está la cobranza con esta familia, en pocas palabras. */
export function contactState(family: Pick<DebtorFamily, 'hasPhone' | 'noticed' | 'lastNotice' | 'promise'>): string {
  if (family.promise?.status === 'OVERDUE') return `No cumplió la promesa del ${shortDay(family.promise.promisedOn)}`;
  if (family.promise?.status === 'PENDING') return `Prometió pagar el ${shortDay(family.promise.promisedOn)}`;
  if (family.noticed && family.lastNotice) return `Avisada ${shortDay(family.lastNotice.at)}`;
  return family.hasPhone ? 'Sin avisar' : 'Sin teléfono';
}
