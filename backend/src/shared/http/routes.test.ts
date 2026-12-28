import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { accessOf } from '../../modules/memberships/access';
import type { Permission } from '../../modules/memberships/permissions';
import { tenantRoute } from './routes';

/** Corre el middleware de permisos de una ruta con el rol y los permisos que leería de la base. */
async function accessCheck(chain: ReturnType<typeof tenantRoute>, role: 'OWNER' | 'ADMIN', granted: Permission[]) {
  const queries = vi.fn(async () => [{ permissions: granted }]);
  const req = {
    auth: { authUserId: 'u', organizationId: 'o', role },
    withTenant: async (fn: (tx: unknown) => Promise<unknown>) => fn({ $queryRaw: queries }),
  } as unknown as Request;
  const json = vi.fn();
  const res = { status: vi.fn(() => ({ json })) } as unknown as Response;
  const outcome = await new Promise<{ passed: boolean; status?: number; body?: unknown }>((resolve) => {
    chain[1]!(req, res, (error?: unknown) => resolve(error ? { passed: false, body: error } : { passed: true }));
    json.mockImplementation((body: unknown) => resolve({ passed: false, status: (res.status as ReturnType<typeof vi.fn>).mock.calls[0]?.[0], body }));
  });
  return { ...outcome, queries };
}

const noop = async () => ({});

describe('tenantRoute', () => {
  it('arma sesión, permiso y handler, y deja el permiso declarado a la vista', () => {
    const chain = tenantRoute(undefined, 'payments.void', noop);
    expect(chain).toHaveLength(3);
    expect(accessOf(chain[1])).toBe('payments.void');
  });

  it('el dueño pasa siempre y ni consulta los permisos', async () => {
    const { passed, queries } = await accessCheck(tenantRoute(undefined, 'payments.void', noop), 'OWNER', []);
    expect(passed).toBe(true);
    expect(queries).not.toHaveBeenCalled();
  });

  it('un administrativo pasa solo con el permiso, leído en este pedido', async () => {
    const chain = tenantRoute(undefined, 'payments.record', noop);
    expect((await accessCheck(chain, 'ADMIN', ['payments.record'])).passed).toBe(true);
    const denied = await accessCheck(chain, 'ADMIN', ['payments.void']);
    expect(denied.passed).toBe(false);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ permission: 'payments.record', error: expect.stringContaining('Cargar pagos') });
  });

  it('con una lista alcanza con uno, y el 403 nombra todos', async () => {
    const chain = tenantRoute(undefined, ['payments.void', 'discounts.manage'], noop);
    expect((await accessCheck(chain, 'ADMIN', ['discounts.manage'])).passed).toBe(true);
    const denied = await accessCheck(chain, 'ADMIN', ['members.view']);
    expect(denied.body).toMatchObject({ permission: ['payments.void', 'discounts.manage'] });
  });

  it('«owner» es solo del dueño, aunque el administrativo tenga todo', async () => {
    const chain = tenantRoute(undefined, 'owner', noop);
    const denied = await accessCheck(chain, 'ADMIN', ['club.settings', 'members.view']);
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'Solo el dueño del club puede hacer esto' });
  });

  it('«staff» deja pasar a cualquiera del equipo sin leer permisos', async () => {
    const { passed, queries } = await accessCheck(tenantRoute(undefined, 'staff', noop), 'ADMIN', []);
    expect(passed).toBe(true);
    expect(queries).not.toHaveBeenCalled();
  });

  it('falla cerrado si no se pueden leer los permisos', async () => {
    const chain = tenantRoute(undefined, 'members.view', noop);
    const req = {
      auth: { authUserId: 'u', organizationId: 'o', role: 'ADMIN' },
      withTenant: async () => { throw new Error('base caída'); },
    } as unknown as Request;
    const next = vi.fn();
    const res = { status: vi.fn(() => ({ json: vi.fn() })) } as unknown as Response;
    chain[1]!(req, res, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledOnce());
    expect(next.mock.calls[0]![0]).toBeInstanceOf(Error);
  });
});
