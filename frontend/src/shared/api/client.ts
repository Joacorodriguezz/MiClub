export type ApiCheck = {
  httpStatus: number;
  body: unknown;
};

/**
 * URL pública de la API. Viene de `VITE_API_URL` (Vite la incrusta en el bundle).
 * Devuelve null si falta o no es http(s): la pantalla lo muestra, no revienta.
 */
export function readApiUrl(): string | null {
  const raw = import.meta.env.VITE_API_URL;
  if (typeof raw !== 'string') return null;
  const url = raw.trim().replace(/\/$/, '');
  return url && /^https?:\/\//.test(url) ? url : null;
}

/** Error con un mensaje listo para mostrar. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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
  const base = readApiUrl();
  if (!base) throw new ApiError(0, 'Falta configurar la dirección de la API (VITE_API_URL).');
  const isFile = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(`${base}/api/v1${path}`, {
      method,
      signal,
      cache: 'no-store',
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
  const detail = (await response.json().catch(() => null)) as { error?: unknown } | null;
  const known = response.status < 500 || response.status === 502 || response.status === 503;
  throw new ApiError(
    response.status,
    known && typeof detail?.error === 'string' ? detail.error : 'El servidor tuvo un problema. Probá de nuevo.',
  );
}

export async function getApiCheck(path: '/health' | '/ready'): Promise<ApiCheck> {
  const base = readApiUrl();
  if (!base) throw new Error('Falta VITE_API_URL');
  const response = await fetch(`${base}${path}`, { headers: { Accept: 'application/json' } });
  return { httpStatus: response.status, body: await response.json().catch(() => null) };
}
