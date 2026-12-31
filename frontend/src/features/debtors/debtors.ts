import type { DebtorFamily } from '../../shared/types/api';
import { PERSON_STATUS, sportsText } from '../people/person.ts';
import { NONE } from '../sports/sportFilter.ts';
import { shortDay } from '../../shared/utils/format.ts';

/** Filtros de deudores. `meses` se elige en las pestañas. Viven en la dirección: se pueden compartir, y al volver de una ficha siguen puestos. */
export const FILTERS = ['disciplina', 'liga', 'categoria', 'tipo', 'situacion', 'nacio', 'meses', 'aviso'] as const;
export type FilterName = (typeof FILTERS)[number] | 'orden' | 'buscar';

export const NOTICES = { sin: ['unnoticed', 'Sin avisar'], avisada: ['noticed', 'Con aviso'], promesa: ['promise-overdue', 'Promesa vencida'], sintel: ['no-phone', 'Sin teléfono'] } as const;
/** El primero es el orden de siempre: más meses y, con los mismos meses, más plata. */
export const SORTS = { meses: ['months', 'Más meses'], deuda: ['debt', 'Mayor deuda'], antigua: ['oldest', 'Deuda más vieja'], nombre: ['name', 'Apellido'] } as const;
/** 0: solo debe cargos sin mes, como una matrícula. */
export const MONTHS_OWED = { 1: '1 mes', 2: '2 meses', 3: '3 meses', 4: '4 o más', 0: 'Otros cargos' } as const;

/** De los filtros de la pantalla a la consulta de la API. Lo que no se entiende se ignora: la dirección la puede escribir cualquiera. */
export function debtorQuery(params: URLSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  const get = (name: FilterName) => params.get(name)?.trim() ?? '';
  if (get('buscar')) query.set('search', get('buscar').slice(0, 100));
  const id = (name: FilterName) => (/^[0-9a-f-]{36}$/i.test(get(name)) ? get(name) : '');
  if (get('disciplina') === NONE) query.set('withoutDiscipline', 'true');
  else {
    if (id('disciplina')) query.set('disciplineId', id('disciplina'));
    if (id('disciplina') && id('liga')) query.set('leagueId', id('liga'));
    if (get('categoria') === NONE) query.set('uncategorized', 'true');
    else if (get('categoria')) query.set('category', get('categoria').slice(0, 80));
  }
  if (id('tipo')) query.set('categoryId', id('tipo'));
  if (['ACTIVE', 'SUSPENDED', 'INACTIVE'].includes(get('situacion'))) query.set('memberStatus', get('situacion'));
  if (/^(19|20)\d\d$/.test(get('nacio'))) query.set('birthYear', get('nacio'));
  if (get('meses') === '0') query.set('maxMonthsOwed', '0');
  else if (/^[1-4]$/.test(get('meses'))) {
    query.set('minMonthsOwed', get('meses'));
    if (get('meses') !== '4') query.set('maxMonthsOwed', get('meses'));
  }
  const notice = Object.hasOwn(NOTICES, get('aviso')) ? NOTICES[get('aviso') as keyof typeof NOTICES] : null;
  if (notice) query.set('notice', notice[0]);
  const sort = Object.hasOwn(SORTS, get('orden')) ? SORTS[get('orden') as keyof typeof SORTS] : null;
  if (sort && sort[0] !== 'months') query.set('sort', sort[0]);
  return query;
}

/** «Familia Acosta» se lista como «Acosta»: así el apellido queda primero y se puede recorrer la columna. */
export const shortName = (name: string) => name.replace(/^familia\s+(?=\S)/i, '');

/** Los nombres de pila de los integrantes. */
export const firstNames = (members: { name: string }[]) => members.map((m) => m.name.split(', ').at(-1)).join(', ');

const gone = (m: { status: string }) => m.status === 'INACTIVE';

/**
 * Cómo se presenta un renglón: el socio con lo que hace o, si comparten la cuenta, el apellido con los nombres y lo que
 * hacen entre todos. Quien se dio de baja figura solo si debe, y se dice: en Socios no está.
 */
export function debtorLabel({ name, members }: Pick<DebtorFamily, 'name' | 'members'>): { name: string; names: string; sports: string } {
  const current = members.filter((m) => m.status !== 'INACTIVE' || m.overdueCents > 0);
  const shown = current.length > 0 ? current : members;
  const sports = shown.flatMap((m) => m.enrollments.filter((e) => e.active));
  if (shown.length === 1) return { name: shown[0]!.name, names: gone(shown[0]!) ? PERSON_STATUS.INACTIVE : '', sports: gone(shown[0]!) ? '' : sportsText(sports) };
  // Entre varios, cada disciplina una vez con sus categorías: «Fútbol Octava y Novena. Vóley».
  const played = new Map<string, Set<string>>();
  for (const s of sports) {
    const categories = played.get(s.disciplineName) ?? new Set();
    if (s.category) categories.add(s.category);
    played.set(s.disciplineName, categories);
  }
  const text = [...played].map(([discipline, categories]) => `${discipline} ${[...categories].join(', ').replace(/, (?=[^,]*$)/, ' y ')}`.trim()).join('. ');
  return { name: shortName(name), names: firstNames(shown.map((m) => (gone(m) ? { name: `${m.name} (de baja)` } : m))), sports: text || sportsText([]) };
}

/** En qué está la cobranza con esta cuenta, en pocas palabras. */
export function contactState(family: Pick<DebtorFamily, 'hasPhone' | 'noticed' | 'lastNotice' | 'promise'>): string {
  if (family.promise?.status === 'OVERDUE') return `No cumplió la promesa del ${shortDay(family.promise.promisedOn)}`;
  if (family.promise?.status === 'PENDING') return `Prometió pagar el ${shortDay(family.promise.promisedOn)}`;
  if (family.noticed && family.lastNotice) return `Aviso del ${shortDay(family.lastNotice.at)}`;
  return family.hasPhone ? 'Sin avisar' : 'Sin teléfono';
}
