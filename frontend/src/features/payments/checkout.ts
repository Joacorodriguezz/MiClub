import type { Payable } from '../../shared/types/api';
import { capital, monthName, today } from '../../shared/utils/format.ts';

/** Con qué volvió la persona del sitio de pago, según la dirección. */
export type Returned = 'confirming' | 'pending' | 'rejected' | 'abandoned';

/**
 * Lee la dirección de vuelta del medio de pago. Solo sirve para saber qué decir mientras tanto: la dirección se puede
 * escribir a mano, así que «acreditado» lo dice únicamente la API, cuando el pago ya está en la cuenta.
 */
export function returnedAs(params: URLSearchParams): Returned {
  switch (params.get('collection_status') ?? params.get('status')) {
    case 'rejected': case 'cancelled': return 'rejected';
    case 'pending': case 'in_process': case 'authorized': return 'pending';
    // Así vuelve quien toca «volver» sin haber pagado.
    case 'null': return 'abandoned';
    default: return 'confirming';
  }
}

/** «Fútbol 12/2026 (Camila)» → «Fútbol, diciembre»: el nombre ya está en el título del grupo. Los de una cuota familiar quedan. */
export function payableLabel(concept: string, person: string | null, now = today()): string {
  const suffix = ` (${person})`;
  const text = person !== null && concept.endsWith(suffix) ? concept.slice(0, -suffix.length) : concept;
  const match = /^(.+?) (0[1-9]|1[0-2])\/(\d{4})( \(.+\))?$/.exec(text);
  if (!match) return text;
  return `${capital(match[1]!)}, ${monthName(Number(match[2]))}${match[3] === now.slice(0, 4) ? '' : ` de ${match[3]}`}${match[4] ?? ''}`;
}

/** Lo que se debe, por integrante y en el orden en que llega. Lo que no es de nadie en particular va al final. */
export function byPerson(dues: readonly Payable[]): { key: string; name: string; dues: Payable[] }[] {
  const groups = new Map<string, { key: string; name: string; dues: Payable[] }>();
  for (const due of [...dues.filter((d) => d.person !== null), ...dues.filter((d) => d.person === null)]) {
    const key = due.person?.id ?? '';
    const group = groups.get(key) ?? { key, name: due.person?.name ?? 'De la familia', dues: [] };
    group.dues.push(due);
    groups.set(key, group);
  }
  return [...groups.values()];
}
