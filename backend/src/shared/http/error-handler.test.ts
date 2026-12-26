import { describe, expect, it, vi } from 'vitest';
import { errorHandler, isPermissionDenied } from './error-handler';

/** Así llega a la API lo que lanza un trigger de permisos de la base (Prisma 7 con el adaptador de pg). */
const triggerError = (message: string, code = '42501') => Object.assign(new Error(message), {
  code: 'P2039',
  meta: { driverAdapterError: { cause: { originalCode: code, originalMessage: message } } },
});

function respond(err: unknown) {
  const res = { getHeader: () => undefined, status: vi.fn().mockReturnThis(), json: vi.fn() };
  errorHandler(err, { path: '/api/v1/x', get: () => undefined } as never, res as never, vi.fn());
  return { status: res.status.mock.calls[0]![0] as number, body: res.json.mock.calls[0]![0] as { error: string } };
}

describe('permiso quitado en medio de una acción de dinero', () => {
  it('el rechazo de la base es un 403 que dice qué falta, no un error del servidor', () => {
    const { status, body } = respond(triggerError('Falta el permiso para cargar pagos'));
    expect(status).toBe(403);
    expect(body.error).toContain('Falta el permiso para cargar pagos');
  });

  it('otros errores de la base siguen siendo 500', () => {
    expect(isPermissionDenied(triggerError('permission denied for table x'))).toBe(false);
    expect(isPermissionDenied(triggerError('Falta el permiso', '23505'))).toBe(false);
    expect(respond(triggerError('boom', 'XX000')).status).toBe(500);
  });
});
