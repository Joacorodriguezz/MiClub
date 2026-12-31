/** Permisos del club en la pantalla. El catálogo y los nombres los define la API: acá solo hay lógica de tildado. */
export interface PermissionInfo { key: string; label: string; description: string; requires: readonly string[] }
export interface PermissionTemplate { id: string; label: string; description: string; permissions: readonly string[] }
export interface Access { role: 'OWNER' | 'ADMIN'; permissions: string[]; labels: Record<string, string>; /** Cantidad para el menú. Null para quien no las concilia. */ pendingTransfers: number | null; transfersEnabled: boolean }

/** ¿Alcanza con lo que tiene? Una lista de permisos alternativos se cumple con cualquiera. */
export function canDo(granted: readonly string[], needed: string | readonly string[]): boolean {
  const options = typeof needed === 'string' ? [needed] : needed;
  return options.some((permission) => granted.includes(permission));
}

/** Tilda o destilda un permiso. Tildar uno suma lo que necesita; destildarlo saca lo que dependía de él. */
export function toggle(selected: readonly string[], key: string, on: boolean, catalog: readonly PermissionInfo[]): string[] {
  const out = new Set(selected);
  const info = new Map(catalog.map((p) => [p.key, p]));
  const add = (k: string) => {
    if (out.has(k)) return;
    out.add(k);
    info.get(k)?.requires.forEach(add);
  };
  const remove = (k: string) => {
    if (!out.delete(k)) return;
    catalog.filter((p) => p.requires.includes(k)).forEach((p) => remove(p.key));
  };
  if (on) add(key); else remove(key);
  return catalog.map((p) => p.key).filter((k) => out.has(k));
}

/** Los mismos permisos, en el orden del catálogo, para comparar y para saber si hay algo por guardar. */
export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k) => b.includes(k));
}
