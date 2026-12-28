export type ApiCheck = {
  httpStatus: number;
  body: unknown;
};

/** Error con un mensaje listo para mostrar. */
export class ApiError extends Error {
  readonly status: number;
  /** El resto de lo que mandó la API con el error, como `openCheckouts`. */
  readonly details: Record<string, unknown>;
  constructor(status: number, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Objeto (va como JSON) o archivo (va tal cual). */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/** Llama a `/api/v1`. Sin `credentials` es una ruta pública. */
export async function request(
  path: string,
  { method = 'GET', body, headers, signal }: RequestOptions = {},
  credentials?: { token: string; clubId: string | null },
): Promise<Response> {
  const isFile = body instanceof Blob;
  let response: Response;
  try {
    // La API está en el mismo origen que la página (proxy `/api`). Va con el JWT en `Authorization`, nunca con la cookie.
    response = await fetch(`/api/v1${path}`, {
      method,
      signal,
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        ...(credentials ? { Authorization: `Bearer ${credentials.token}` } : {}),
        ...(credentials?.clubId ? { 'X-Organization-Id': credentials.clubId } : {}),
        ...(body === undefined ? {} : { 'Content-Type': isFile ? 'application/octet-stream' : 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, 'No hay conexión con el servidor. Probá de nuevo en un minuto.');
  }
  if (response.ok) return response;
  if (credentials && response.status === 401) throw new ApiError(401, 'Tu sesión venció. Salí y volvé a ingresar.');
  const detail = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const known = response.status < 500 || response.status === 502 || response.status === 503;
  throw new ApiError(
    response.status,
    known && typeof detail?.error === 'string' ? detail.error : 'El servidor tuvo un problema. Probá de nuevo.',
    detail ?? {},
  );
}

export async function getApiCheck(path: '/health' | '/ready'): Promise<ApiCheck> {
  const response = await fetch(`/api${path}`, { headers: { Accept: 'application/json' }, credentials: 'omit' });
  return { httpStatus: response.status, body: await response.json().catch(() => null) };
}
