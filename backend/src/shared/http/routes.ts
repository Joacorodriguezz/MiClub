/**
 * TEMPORAL. `tenantRoute` vive en `src/http/tenant-route.ts`: arma rutas con permisos y por eso necesita a
 * `modules/auth` y `modules/memberships`, que `shared/` no puede importar.
 *
 * Esta reexportación queda para quienes todavía importan la ruta vieja: `finance`, `payments`, `imports` y
 * `memberships/member.routes.ts`, que tenían ramas abiertas al moverlo (#45, #46). Cuando se integren, cambiar
 * esos imports a `../../http/tenant-route` y borrar este archivo. Es la única excepción a la regla de ESLint.
 */
// eslint-disable-next-line no-restricted-imports
export { serialize, tenantRoute, type RouteContext } from '../../http/tenant-route';
