import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { PERMISSION_KEYS } from '../../modules/memberships/permissions';
import { ROUTE_MATRIX } from '../../testing/route-matrix';
import { assertRoutesDeclareAccess, isOutsideClubStaff, listRoutes, undeclaredRoutes } from './route-access';
import { tenantRoute } from './routes';

describe('permiso declarado en cada ruta', () => {
  it('la app real arranca: ninguna ruta del equipo queda sin permiso', () => {
    const app = createApp();
    expect(undeclaredRoutes(app)).toEqual([]);
    expect(listRoutes(app).length).toBeGreaterThan(80);
  });

  it('una ruta sin permiso declarado hace fallar el chequeo, con su nombre', () => {
    const app = createApp();
    const router = Router();
    router.get('/olvidada', (_req, res) => res.json({}));
    router.post('/declarada', tenantRoute(undefined, 'members.view', async () => ({})));
    app.use('/api/v1', router);
    expect(undeclaredRoutes(app).map((r) => `${r.method} ${r.path}`)).toEqual(['GET /api/v1/olvidada']);
    expect(() => assertRoutesDeclareAccess(app)).toThrow(/GET \/api\/v1\/olvidada/);
  });

  it('solo se eximen la salud, lo público y la cuenta de cada persona', () => {
    expect(isOutsideClubStaff({ method: 'GET', path: '/api/v1/me/people' })).toBe(true);
    expect(isOutsideClubStaff({ method: 'POST', path: '/api/v1/public/pay/:token/checkout' })).toBe(true);
    expect(isOutsideClubStaff({ method: 'POST', path: '/api/v1/webhooks/mercado-pago' })).toBe(true);
    expect(isOutsideClubStaff({ method: 'POST', path: '/api/v1/organizations' })).toBe(true);
    expect(isOutsideClubStaff({ method: 'GET', path: '/api/v1/organizations' })).toBe(false);
    expect(isOutsideClubStaff({ method: 'GET', path: '/api/v1/accounts' })).toBe(false);
    expect(isOutsideClubStaff({ method: 'DELETE', path: '/api/v1/members/:id' })).toBe(false);
  });
});

describe('matriz de rutas por permiso', () => {
  it('la tabla y las rutas reales coinciden, en las dos direcciones', () => {
    const real = Object.fromEntries(
      listRoutes(createApp())
        .filter((r) => !isOutsideClubStaff(r))
        .map((r) => [`${r.method} ${r.path.replace(/^\/api\/v1/, '')}`, r.access]),
    );
    expect(real).toEqual(ROUTE_MATRIX);
  });

  it('cada permiso del catálogo exige al menos una ruta, y el dueño tiene rutas propias', () => {
    const used = new Set(Object.values(ROUTE_MATRIX).flat());
    for (const key of PERMISSION_KEYS) expect(used.has(key), key).toBe(true);
    expect(used.has('owner')).toBe(true);
  });
});
