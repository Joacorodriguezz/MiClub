import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { requireRole } from './requireRole';

function run(role: 'OWNER' | 'ADMIN' | undefined, allowed: Parameters<typeof requireRole>) {
  const req = { auth: role ? { authUserId: 'u', organizationId: 'o', role } : undefined } as unknown as Request;
  const json = vi.fn();
  const res = {
    status: vi.fn(() => ({ json })),
  } as unknown as Response;
  const next = vi.fn();
  requireRole(...allowed)(req, res, next);
  return { next, res, json };
}

describe('requireRole', () => {
  it('deja pasar a un rol listado', () => {
    const { next } = run('ADMIN', ['OWNER', 'ADMIN']);
    expect(next).toHaveBeenCalledOnce();
  });

  it('responde 403 a un rol que no está listado', () => {
    const { next, res, json } = run('ADMIN', ['OWNER']);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: 'Sin acceso' });
  });

  it('responde 401 si no hay contexto de auth', () => {
    const { next, res } = run(undefined, ['OWNER', 'ADMIN']);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('sin roles listados, ningún rol pasa', () => {
    const { next, res } = run('OWNER', []);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
