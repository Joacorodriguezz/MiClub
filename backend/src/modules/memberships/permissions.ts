/**
 * Catálogo de permisos del club. Lo asigna el OWNER, persona por persona; el OWNER tiene todos.
 *
 * Cortos y en lenguaje de tesorería: alguien que no es técnico los tiene que entender al tildarlos.
 * La base guarda el mismo listado (`app_permission_catalog()`); un test comprueba que coincidan.
 * Agregar uno es una migración que reemplaza esa función, más una entrada acá.
 */
export const PERMISSION_KEYS = [
  'members.view',
  'members.edit',
  'finance.view',
  'payments.record',
  'payments.void',
  'billing.issue',
  'discounts.manage',
  'debtors.notify',
  'transfers.reconcile',
  'pricing.manage',
  'club.settings',
  'people.invite',
  'squad.view',
  'matches.edit',
  'measurements.manage',
  'anthropometry.manage',
] as const;

export type Permission = (typeof PERMISSION_KEYS)[number];

export interface PermissionInfo {
  key: Permission;
  /** Nombre corto, como se muestra en la pantalla y en el 403. */
  label: string;
  /** Una frase: qué deja hacer. */
  description: string;
  /** Lo que hace falta para usarlo en la práctica. Tildarlo tilda también esto. */
  requires: readonly Permission[];
}

export const PERMISSIONS: readonly PermissionInfo[] = [
  { key: 'members.view', label: 'Ver padrón', description: 'Ver socios, cuentas, categorías y disciplinas.', requires: [] },
  {
    key: 'members.edit', label: 'Editar padrón',
    description: 'Dar de alta y modificar socios y cuentas, inscribirlos en disciplinas e importar una planilla.',
    requires: ['members.view'],
  },
  {
    key: 'finance.view', label: 'Ver deudas y pagos',
    description: 'Ver el resumen, lo que debe cada cuenta, sus pagos, los comprobantes y la actividad reciente.', requires: ['members.view'],
  },
  {
    key: 'payments.record', label: 'Cargar pagos',
    description: 'Registrar un pago en efectivo, por transferencia u otro medio.', requires: ['finance.view'],
  },
  {
    key: 'payments.void', label: 'Anular pagos y cargos',
    description: 'Anular un pago o un cargo, siempre con un motivo. Queda el registro: nada se borra.', requires: ['finance.view'],
  },
  {
    key: 'billing.issue', label: 'Emitir cuotas',
    description: 'Generar las cuotas de cada mes y cargar cobros extraordinarios.', requires: ['finance.view'],
  },
  {
    key: 'discounts.manage', label: 'Descuentos y becas',
    description: 'Dar una beca o un descuento a un socio, y retirarlos.', requires: ['finance.view'],
  },
  {
    key: 'debtors.notify', label: 'Avisar deudores',
    description: 'Armar y mandar los avisos de deuda por WhatsApp.', requires: ['finance.view'],
  },
  {
    key: 'transfers.reconcile', label: 'Conciliar transferencias',
    description: 'Cargar los movimientos del banco y confirmar de quién es cada uno.', requires: ['finance.view'],
  },
  {
    key: 'pricing.manage', label: 'Precios y disciplinas',
    description: 'Cambiar precios, categorías, disciplinas, ligas, temporadas y las reglas de descuento.', requires: ['members.view'],
  },
  {
    key: 'club.settings', label: 'Configuración del club',
    description: 'Cambiar el nombre, el vencimiento y el color del club, y ver el uso de la IA.', requires: [],
  },
  {
    key: 'people.invite', label: 'Invitar a socios',
    description: 'Invitar a un socio, o a quien lo tiene a cargo, a ver sus cuotas y pagarlas desde su cuenta.', requires: ['members.view'],
  },
  {
    key: 'squad.view', label: 'Ver sus planteles',
    description: 'Para directores técnicos: ver a los jugadores de las categorías que le asignes, con su posición y contacto de emergencia. Sin deudas ni pagos.',
    requires: [],
  },
  {
    key: 'matches.edit', label: 'Cargar partidos',
    description: 'Cargar los partidos de sus planteles: rival, resultado, quiénes jugaron y los cambios.', requires: ['squad.view'],
  },
  {
    key: 'measurements.manage', label: 'Ver y cargar mediciones',
    description: 'Ver y cargar la estatura y el peso de los jugadores de sus planteles. Son datos sensibles, muchas veces de menores.', requires: ['squad.view'],
  },
  {
    key: 'anthropometry.manage', label: 'Ver y cargar antropometría',
    description: 'Para nutricionistas: además de la estatura y el peso, ver y cargar pliegues, perímetros y diámetros de los jugadores de sus planteles. Son datos sensibles, muchas veces de menores.',
    requires: ['measurements.manage'],
  },
] as const;

export const PERMISSION_LABELS: Record<Permission, string> = Object.fromEntries(
  PERMISSIONS.map((p) => [p.key, p.label]),
) as Record<Permission, string>;

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSION_KEYS as readonly string[]).includes(value);
}

/**
 * Plantillas para precargar las casillas al invitar. No son roles: no se guardan, no hay vínculo
 * entre la plantilla y la persona. Lo que queda es lo que el dueño dejó tildado.
 */
export const PERMISSION_TEMPLATES: readonly { id: string; label: string; description: string; permissions: readonly Permission[] }[] = [
  {
    id: 'treasurer', label: 'Tesorero', description: 'Maneja la plata: cobra, anula, emite y concilia.',
    permissions: ['members.view', 'finance.view', 'payments.record', 'payments.void', 'billing.issue', 'discounts.manage', 'debtors.notify', 'transfers.reconcile'],
  },
  {
    id: 'collector', label: 'Cobrador', description: 'Cobra en mano y avisa a quien debe.',
    permissions: ['members.view', 'finance.view', 'payments.record', 'debtors.notify'],
  },
  {
    id: 'secretary', label: 'Secretaría', description: 'Cuida el padrón y suma a los socios a la app.',
    permissions: ['members.view', 'members.edit', 'people.invite'],
  },
  {
    id: 'coach', label: 'Director técnico', description: 'Ve a los jugadores de sus categorías y carga los partidos, sin deudas ni pagos.',
    permissions: ['squad.view', 'matches.edit'],
  },
  {
    id: 'nutritionist', label: 'Nutricionista', description: 'Ve y carga las mediciones y la antropometría de los jugadores de sus categorías, sin deudas ni pagos.',
    permissions: ['squad.view', 'measurements.manage', 'anthropometry.manage'],
  },
];

/** Agrega lo que cada permiso necesita para servir (ver `requires`). Devuelve la lista ordenada y sin repetidos. */
export function withRequirements(permissions: readonly Permission[]): Permission[] {
  const out = new Set<Permission>();
  const add = (key: Permission) => {
    if (out.has(key)) return;
    out.add(key);
    PERMISSIONS.find((p) => p.key === key)?.requires.forEach(add);
  };
  permissions.forEach(add);
  return [...out].sort();
}
