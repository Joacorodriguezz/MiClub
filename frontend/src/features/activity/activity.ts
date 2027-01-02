import { periodName } from '../../shared/utils/format.ts';

/** Un registro de la auditoría. `before` y `after` solo llegan con el permiso «Configuración del club». */
export interface AuditEntry { id: string; at: string; by: string | null; entity: string; action: string; before?: unknown; after?: unknown }

/** Qué pasó, en pasado y con la persona como sujeto: «Agregó una disciplina». La clave es `entidad.acción`. */
const PHRASES: Record<string, string> = {
  'account.create': 'Agregó una cuenta', 'account.update': 'Cambió los datos de contacto de una cuenta',
  'billing_period.create': 'Preparó un mes para cobrar', 'billing_period.issue': 'Emitió las cuotas del mes',
  'billing_settings.update': 'Cambió cómo se suman los descuentos',
  'category.create': 'Agregó un tipo de socio', 'category.delete': 'Dio de baja un tipo de socio',
  'category.set-price': 'Cambió el precio de la cuota social', 'category.set-discipline-price': 'Cambió el precio de una disciplina',
  'category_equivalence.create': 'Agregó una categoría por edad', 'category_equivalence.update': 'Cambió una categoría por edad',
  'category_equivalence.remove': 'Quitó una categoría por edad',
  'charge.create': 'Agregó un cargo', 'charge.void': 'Anuló un cargo', 'charge.discount': 'Hizo un descuento en un cargo',
  'charge.late-fee': 'Se sumó un recargo por mora', 'charge.late-fee-keep': 'Dejó un recargo por mora', 'charge.price-freeze': 'Se conservó el precio de una cuota adelantada',
  'collection_notice.create': 'Mandó un aviso de deuda',
  'collection_rules.update': 'Cambió las reglas de cobro',
  'discipline.create': 'Agregó una disciplina', 'discipline.update': 'Cambió el nombre de una disciplina', 'discipline.deactivate': 'Dio de baja una disciplina',
  'discount_rule.create': 'Agregó un descuento automático', 'discount_rule.update': 'Cambió un descuento automático',
  'enrollment.create': 'Anotó a un socio en una disciplina', 'enrollment.end': 'Dio de baja a un socio de una disciplina',
  'enrollment.set-category-exception': 'Puso a un socio en otra categoría', 'enrollment.clear-category-exception': 'Volvió a un socio a la categoría que le toca por edad',
  'enrollment.copy-category-exception': 'Mantuvo a un socio en otra categoría para la temporada nueva',
  'import.confirm': 'Importó socios desde una planilla',
  'league.create': 'Agregó una liga', 'league.update': 'Cambió el nombre de una liga', 'league.deactivate': 'Dio de baja una liga',
  'league.copy-equivalences': 'Copió las categorías de otra temporada', 'league.confirm-equivalences': 'Confirmó las categorías de una liga',
  'league.reopen-equivalences': 'Volvió a abrir las categorías de una liga',
  'membership.add': 'Sumó a alguien al equipo', 'membership.remove': 'Quitó a alguien del equipo',
  'membership_invitation.create': 'Invitó a alguien al equipo', 'membership_invitation.accept': 'Aceptó la invitación al equipo',
  'membership_invitation.revoke': 'Canceló una invitación al equipo', 'membership_permissions.backfill': 'Quedaron asignados los permisos iniciales de alguien del equipo',
  'membership_permissions.update': 'Cambió los permisos de alguien del equipo',
  'squad_assignments.update': 'Cambió los planteles de alguien del equipo',
  'anthropometry.create': 'Cargó una toma antropométrica de un jugador',
  'anthropometry.void': 'Anuló una toma antropométrica de un jugador',
  'body_measurement.create': 'Cargó una medición de un jugador',
  'body_measurement.void': 'Anuló una medición de un jugador',
  'match.create': 'Cargó un partido',
  'match.update': 'Cambió un partido',
  'match.void': 'Anuló un partido',
  'discipline.match-rules': 'Cambió cómo se juegan los partidos de una disciplina',
  'organization.update': 'Cambió los datos del club',
  'payment.provider-payment': 'Entró un pago por la app', 'payment.provider-reversal': 'Se devolvió un pago hecho por la app',
  'payment.refund-recorded': 'Registró la devolución de un pago hecho por la app', 'payment_notices.dismiss': 'Cerró avisos de pago',
  'payment_integration.remove-retained': 'Quitó una cuenta de cobro anterior',
  'payment.provider-partial-refund': 'Se devolvió una parte de un pago hecho por la app',
  'payment.release-advance': 'Liberó una cuota adelantada', 'payment.resolve-review': 'Revisó un pago',
  'payment_integration.connect': 'Conectó un medio de cobro', 'payment_integration.disconnect': 'Desconectó un medio de cobro',
  'payment_integration.activate': 'Cambió el medio de cobro en uso',
  'payment_integration.revoked': 'Se cortó la conexión con un medio de cobro',
  'payment_promise.create': 'Anotó una promesa de pago',
  'person.create': 'Agregó un socio', 'person.update': 'Cambió los datos de un socio',
  'person_invitation.create': 'Invitó a un socio a ver sus cuotas', 'person_invitation.revoke': 'Canceló la invitación de un socio',
  'person_user_link.accept': 'Aceptó la invitación para ver sus cuotas', 'person_user_link.revoke': 'Le quitó el acceso a un socio',
  'scholarship.create': 'Dio una beca', 'scholarship.revoke': 'Terminó una beca',
  'season.create': 'Agregó una temporada', 'season.update': 'Cambió las fechas de una temporada',
  'transfer_details.update': 'Cambió los datos para transferir al club',
  'transfer.confirm': 'Dijo de quién era una transferencia', 'transfer.discard': 'Descartó una transferencia',
};
const STATUS: Record<string, string> = { ACTIVE: 'Reactivó a un socio', SUSPENDED: 'Suspendió a un socio', INACTIVE: 'Dio de baja a un socio' };

const record = (value: unknown) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** Sobre quién o qué fue, si se sabe. */
function subject(entry: AuditEntry): string {
  const data = { ...record(entry.before), ...record(entry.after) };
  if (typeof data.lastName === 'string' && typeof data.firstName === 'string') return `${data.lastName}, ${data.firstName}`;
  if (entry.entity === 'billing_period' && typeof data.year === 'number' && typeof data.month === 'number') return periodName({ year: data.year, month: data.month });
  if (entry.entity === 'season' && typeof data.year === 'number') return String(data.year);
  if (entry.entity === 'charge' && typeof data.concept === 'string') return data.concept;
  return entry.entity !== 'organization' && typeof data.name === 'string' ? data.name : '';
}

export function describe(entry: AuditEntry): string {
  const before = record(entry.before).status;
  const after = record(entry.after).status;
  const changed = entry.entity === 'person' && entry.action === 'update' && typeof after === 'string' && before !== after ? STATUS[after] : undefined;
  // Una acción que esta versión no conoce se cuenta igual, sin mostrar un código.
  const phrase = changed ?? PHRASES[`${entry.entity}.${entry.action}`] ?? 'Hizo un cambio';
  const about = subject(entry);
  return about ? `${phrase}: ${about}` : phrase;
}
