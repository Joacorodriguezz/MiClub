import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { COBRANZA_ROLES, tenantRoute } from './routes';

/** Corre el middleware de roles de una ruta con el rol que dejó `requireTenant`. */
function roleCheck(chain: ReturnType<typeof tenantRoute>, role: string) {
  const req = { auth: { authUserId: 'u', organizationId: 'o', role } } as unknown as Request;
  const json = vi.fn();
  const res = { status: vi.fn(() => ({ json })) } as unknown as Response;
  const next = vi.fn();
  chain[1]!(req, res, next);
  return { next, res };
}

describe('tenantRoute', () => {
  it('por defecto exige un rol de cobranza (OWNER o ADMIN) además de la sesión', () => {
    expect(COBRANZA_ROLES).toEqual(['OWNER', 'ADMIN']);
    const chain = tenantRoute(undefined, async () => ({}));
    expect(chain).toHaveLength(3);
    expect(roleCheck(chain, 'OWNER').next).toHaveBeenCalledOnce();
    expect(roleCheck(chain, 'ADMIN').next).toHaveBeenCalledOnce();
  });

  it('falla cerrado con un rol que no es de cobranza', () => {
    const { next, res } = roleCheck(tenantRoute(undefined, async () => ({})), 'COBRADOR');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('acepta una lista de roles propia', () => {
    const chain = tenantRoute(undefined, async () => ({}), { roles: ['OWNER'] });
    expect(roleCheck(chain, 'ADMIN').next).not.toHaveBeenCalled();
    expect(roleCheck(chain, 'OWNER').next).toHaveBeenCalledOnce();
  });
});
