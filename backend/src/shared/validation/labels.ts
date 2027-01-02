/**
 * Cómo se llama cada campo para quien lee el error. La API valida con nombres en inglés (`holder`, `amountCents`);
 * en la pantalla no pueden aparecer. Un campo que falte acá da un mensaje genérico, nunca su nombre interno.
 */
const LABELS: Record<string, string> = {
  accountId: 'Cuenta', accountIds: 'Cuentas', active: 'Estado', alias: 'Alias', amountCents: 'Importe', birthDate: 'Fecha de nacimiento',
  birthYear: 'Año de nacimiento', birthYearFrom: 'Año de nacimiento desde', birthYearTo: 'Año de nacimiento hasta',
  categoryId: 'Tipo de socio', cbu: 'CBU o CVU', channel: 'Medio del aviso', chargeId: 'Cuota', chargeIds: 'Cuotas', color: 'Color',
  concept: 'Concepto', daysAfterDue: 'Días después del vencimiento', description: 'Descripción', disciplineId: 'Disciplina', dni: 'DNI',
  dueDate: 'Vencimiento', dueDay: 'Día de vencimiento', email: 'Email', endedOn: 'Fecha de baja', endsOn: 'Fecha de fin',
  externalReference: 'Número de operación', fecha: 'Fecha', firstName: 'Nombre', fixedCents: 'Importe fijo', holder: 'Titular',
  joinedOn: 'Fecha de alta', joinProration: 'Alta a mitad de mes', lastName: 'Apellido', lateFee: 'Recargo por mora', leagueId: 'Liga',
  leftOn: 'Fecha de baja', method: 'Medio de pago', month: 'Mes', months: 'Meses que se cobran', billingMonths: 'Meses que se cobran',
  category: 'Categoría', manualMinutes: 'Minutos', matchMaxSubstitutions: 'Cambios permitidos', matchMinutes: 'Duración', matchStarters: 'Titulares',
  heightMm: 'Estatura', measuredOn: 'Fecha de la medición', weightG: 'Peso', minute: 'Minuto', minutes: 'Duración', opponent: 'Rival', opponentScore: 'Resultado del rival', ownScore: 'Resultado', playedOn: 'Fecha del partido',
  tricepsFold: 'Pliegue del tríceps', subscapularFold: 'Pliegue subescapular', bicepsFold: 'Pliegue del bíceps',
  iliacCrestFold: 'Pliegue de la cresta ilíaca', supraspinaleFold: 'Pliegue supraespinal', abdominalFold: 'Pliegue abdominal',
  thighFold: 'Pliegue del muslo', calfFold: 'Pliegue de la pantorrilla', relaxedArmGirth: 'Perímetro del brazo relajado',
  flexedArmGirth: 'Perímetro del brazo flexionado', waistGirth: 'Perímetro de cintura', hipGirth: 'Perímetro de cadera',
  thighGirth: 'Perímetro del muslo', calfGirth: 'Perímetro de la pantorrilla', humerusBreadth: 'Diámetro del húmero',
  wristBreadth: 'Diámetro de la muñeca', femurBreadth: 'Diámetro del fémur', sittingHeight: 'Talla sentado',
  armSpan: 'Envergadura',
  players: 'Jugadores', substitutions: 'Cambios', venue: 'Dónde se juega',
  name: 'Nombre', note: 'Nota', notes: 'Nota', occurredOn: 'Fecha', paidAt: 'Fecha del pago', password: 'Contraseña',
  people: 'Socios', percentBp: 'Porcentaje', permissions: 'Permisos', personId: 'Socio', phone: 'Teléfono', promisedOn: 'Fecha prometida',
  reason: 'Motivo', role: 'Rol', search: 'Búsqueda', seasonId: 'Temporada', siblingScope: 'A quién alcanza el precio hermano',
  startedOn: 'Fecha de alta', startsOn: 'Fecha de inicio', status: 'Estado', transfers: 'Transferencias', type: 'Tipo',
  validFrom: 'Vigente desde', validTo: 'Vigente hasta', valueType: 'Tipo de descuento', year: 'Año',
};

export const fieldLabel = (field: string): string => LABELS[field] ?? 'Dato inválido';

/** «Titular: es obligatorio»; en una lista, «Importe (fila 3): es obligatorio». */
export function fieldError(path: string | readonly PropertyKey[], message: string): string {
  const parts = typeof path === 'string' ? [path] : path;
  const field = parts.filter((p) => typeof p === 'string').at(-1);
  const row = parts.find((p) => typeof p === 'number');
  if (field === undefined) return message;
  // «Dato inválido: no es válido» repite lo mismo.
  if (!(field in LABELS) && message === 'no es válido') return `Hay un dato que no es válido${row === undefined ? '' : ` (fila ${row + 1})`}`;
  return `${fieldLabel(field)}${row === undefined ? '' : ` (fila ${row + 1})`}: ${message}`;
}
