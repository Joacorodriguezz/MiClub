import { ApiError, readApiUrl } from '../../shared/api/client';

/**
 * Cliente de la identidad propia de MiClub (`/api/auth/*` de la API). Solo habla con la
 * API propia: no hay ningún servicio externo de autenticación.
 *
 * El navegador guarda el TOKEN DE SESIÓN (opaco, dura horas) y pide con él un JWT de 5
 * minutos para cada llamada. Cerrar la sesión o cambiar la contraseña lo invalida en el
 * servidor al instante.
 */
const SESSION_KEY = 'miclub.session';

export const storedSession = {
  read: () => localStorage.getItem(SESSION_KEY),
  write: (token: string) => localStorage.setItem(SESSION_KEY, token),
  clear: () => localStorage.removeItem(SESSION_KEY),
};

function base(): string {
  const url = readApiUrl();
  if (!url) throw new ApiError(0, 'Falta configurar la dirección de la API (VITE_API_URL).');
  return url;
}

async function call(path: string, init: RequestInit & { session?: string | null } = {}): Promise<Response> {
  const { session, headers, ...rest } = init;
  try {
    return await fetch(`${base()}/api/auth${path}`, {
      ...rest,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
        ...(session ? { Authorization: `Bearer ${session}` } : {}),
        ...headers,
      },
    });
  } catch {
    throw new ApiError(0, 'No hay conexión con el servidor. Probá de nuevo en un minuto.');
  }
}

const TOO_MANY = 'Demasiados intentos. Esperá unos minutos y probá de nuevo.';

export async function signInRequest(email: string, password: string): Promise<string> {
  const response = await call('/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (response.status === 429) throw new ApiError(429, TOO_MANY);
  if (response.status === 401 || response.status === 400) throw new ApiError(401, 'El email o la contraseña no coinciden.');
  const session = response.headers.get('set-auth-token');
  if (!response.ok || !session) throw new ApiError(response.status, 'No se pudo ingresar. Probá de nuevo.');
  return session;
}

/** JWT de 5 minutos para esta sesión. 401 si la sesión ya no existe. */
export async function fetchAccessToken(session: string): Promise<string> {
  const response = await call('/token', { session });
  if (response.status === 401 || response.status === 403) throw new ApiError(401, 'Tu sesión venció. Volvé a ingresar.');
  const body = (await response.json().catch(() => null)) as { token?: unknown } | null;
  if (!response.ok || typeof body?.token !== 'string') throw new ApiError(response.status, 'No se pudo renovar la sesión. Probá de nuevo.');
  return body.token;
}

export async function signOutRequest(session: string): Promise<void> {
  await call('/sign-out', { method: 'POST', session, body: '{}' }).catch(() => undefined);
}

/** La respuesta es la misma exista o no la cuenta: no se revela quién está registrado. */
export async function requestPasswordReset(email: string): Promise<void> {
  const response = await call('/request-password-reset', {
    method: 'POST', body: JSON.stringify({ email, redirectTo: `${window.location.origin}/restablecer` }),
  });
  if (response.status === 429) throw new ApiError(429, TOO_MANY);
  if (!response.ok) throw new ApiError(response.status, 'No se pudo enviar el pedido. Probá de nuevo.');
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const response = await call('/reset-password', { method: 'POST', body: JSON.stringify({ token, newPassword }) });
  if (response.status === 429) throw new ApiError(429, TOO_MANY);
  if (response.status === 400) {
    const detail = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const message = typeof detail?.message === 'string' ? detail.message : '';
    throw new ApiError(400, /contraseña|caracteres|clave/i.test(message)
      ? message
      : 'El link no sirve o ya se usó. Pedí uno nuevo desde «Olvidé mi contraseña».');
  }
  if (!response.ok) throw new ApiError(response.status, 'No se pudo cambiar la contraseña. Probá de nuevo.');
}
