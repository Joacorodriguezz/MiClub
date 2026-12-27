import type { Express } from 'express';
import { type Access, accessOf } from '../../modules/memberships/access';

export interface DeclaredRoute {
  method: string;
  /** Con el prefijo de montaje: `/api/v1/accounts/:id`. */
  path: string;
  /** Lo que declaró la ruta. `undefined` = nada. */
  access: Access | undefined;
}

interface Layer {
  name?: string;
  route?: { path: string | string[]; methods: Record<string, boolean>; stack: { handle: unknown }[] };
  handle?: { stack?: Layer[] };
  regexp?: { source: string; fast_slash?: boolean };
}

function mountPath(layer: Layer): string {
  if (!layer.regexp || layer.regexp.fast_slash) return '';
  const match = /^\^((?:\\\/[^\\/?()]+)+)\\\/\?\(\?=\\\/\|\$\)$/.exec(layer.regexp.source);
  return match ? match[1]!.replace(/\\\//g, '/') : '/<?>';
}

function walk(stack: Layer[], prefix: string, out: DeclaredRoute[]): void {
  for (const layer of stack) {
    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const access = layer.route.stack.map((l) => accessOf(l.handle)).find((a) => a !== undefined);
      for (const path of paths) {
        for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: prefix + path, access });
      }
    } else if (layer.name === 'router' && layer.handle?.stack) {
      walk(layer.handle.stack, prefix + mountPath(layer), out);
    }
  }
}

/** Todas las rutas montadas en la app, con el permiso que declaró cada una. */
export function listRoutes(app: Express): DeclaredRoute[] {
  const stack = (app as unknown as { _router?: { stack: Layer[] } })._router?.stack ?? [];
  const out: DeclaredRoute[] = [];
  walk(stack, '', out);
  return out;
}

/**
 * Rutas que NO son del equipo de un club y por eso no declaran un permiso:
 * - salud y sesión (`/health`, `/ready`, también bajo `/api`, y `/session`) y la identidad propia (`/api/auth/*`);
 * - lo público: link de pago del socio, avisos de Mercado Pago, invitaciones por link;
 * - la cuenta de cada persona (`/api/v1/me/*`: «mis clubes», las cuotas del socio) y el alta de un club.
 * Cada una tiene su propia guarda; cualquier otra ruta tiene que declarar un permiso.
 */
export function isOutsideClubStaff(route: Pick<DeclaredRoute, 'method' | 'path'>): boolean {
  const { method, path } = route;
  if (['/health', '/api/health', '/ready', '/api/ready', '/session'].includes(path)) return true;
  if (path.startsWith('/api/auth/')) return true;
  if (path.startsWith('/api/v1/public/') || path.startsWith('/api/v1/webhooks/')) return true;
  if (path.startsWith('/api/v1/me/')) return true;
  return method === 'POST' && path === '/api/v1/organizations';
}

/** Las rutas del equipo de un club que no declaran permiso. Vacío = todo declarado. */
export function undeclaredRoutes(app: Express): DeclaredRoute[] {
  return listRoutes(app).filter((r) => r.access === undefined && !isOutsideClubStaff(r));
}

/**
 * Falla el arranque si una ruta del equipo del club no declara qué permiso exige. Una ruta nueva
 * se arma con `tenantRoute(auth, <permiso>, handler)`: sin eso, no levanta.
 */
export function assertRoutesDeclareAccess(app: Express): void {
  const missing = undeclaredRoutes(app);
  if (missing.length > 0) {
    throw new Error(
      `Rutas sin permiso declarado (usá tenantRoute(auth, <permiso>, handler)): ${missing.map((r) => `${r.method} ${r.path}`).join(', ')}`,
    );
  }
}
