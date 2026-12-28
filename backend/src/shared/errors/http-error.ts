/**
 * Error con un status HTTP. El error handler de `app.ts` responde con ese status
 * y, si es menor a 500, con el mensaje (pensado para mostrarse al usuario).
 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Datos para la pantalla que se suman al cuerpo del error (solo 4xx). Nada sensible. */
    public readonly details?: Record<string, number | string | boolean | readonly string[]>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string) => new HttpError(400, message);
export const notFound = (message: string) => new HttpError(404, message);
export const conflict = (message: string) => new HttpError(409, message);

/** Violación de un índice único reportada por Prisma (`P2002`). */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === 'P2002';
}
