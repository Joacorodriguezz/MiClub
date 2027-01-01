import type { PersonRow, Sport } from '../../shared/types/api';
import { plural, shortDay } from '../../shared/utils/format.ts';

export const PERSON_STATUS = { ACTIVE: 'En actividad', SUSPENDED: 'En suspenso', INACTIVE: 'De baja' } as const;

/** Contacto visible al dejar de compartir cuenta. */
export const contactValue = (accountValue: string | null, ownValue: string | null, useOwnFallback: boolean) =>
  accountValue ?? (useOwnFallback ? ownValue : null);

/** Años cumplidos entre dos fechas `YYYY-MM-DD`. */
export function yearsBetween(from: string, to: string): number {
  const years = Number(to.slice(0, 4)) - Number(from.slice(0, 4));
  return Math.max(0, to.slice(5) < from.slice(5) ? years - 1 : years);
}

/** «15 años, nació en 2011» */
export const ageText = (birthDate: string, today: string) => `${plural(yearsBetween(birthDate, today), 'año', 'años')}, nació en ${birthDate.slice(0, 4)}`;

/** «hace 7 años», «este año» */
export function seniority(joinedOn: string, today: string): string {
  const years = yearsBetween(joinedOn, today);
  return years > 0 ? `hace ${plural(years, 'año', 'años')}` : 'hace menos de un año';
}

/** «40111222» → «40.111.222» */
export const dniText = (dni: string) => (/^\d{7,8}$/.test(dni) ? Number(dni).toLocaleString('es-AR') : dni);

/** «Fútbol Sexta, Vóley sin categoría» */
export const sportsText = (sports: readonly Sport[]) =>
  sports.length === 0 ? 'Sin disciplina' : sports.map((s) => `${s.disciplineName} ${s.category ?? 'sin categoría'}`).join(', ');

type Dues = Pick<PersonRow, 'debtCents' | 'overdueCents' | 'monthsOwed' | 'oldestDueDate'>;

/** Cómo está con la cuota, en pocas palabras. */
export function duesText({ debtCents, overdueCents, monthsOwed }: Dues): string {
  if (!debtCents) return 'Al día';
  if (!overdueCents) return 'Todavía no venció';
  return monthsOwed ? `Debe ${plural(monthsOwed, 'mes', 'meses')}` : 'Tiene deuda vencida';
}

/** Lo mismo en la ficha, con desde cuándo. */
export const duesSince = (p: Dues) => `${duesText(p)}${p.overdueCents && p.oldestDueDate ? `, desde el ${shortDay(p.oldestDueDate)}` : ''}`;
