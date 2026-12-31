import { ApiError } from '../../shared/api/client.ts';

/**
 * Cliente de la identidad propia de MiClub (`/api/auth/*`, el mismo origen que la página).
 *
 * La sesión vive en una cookie `HttpOnly` + `SameSite=Lax` que pone el servidor: el
 * JavaScript de la página no la ve ni la guarda. Con ella se pide un JWT de 5 minutos
 * (`/token`) que queda SOLO en memoria (ver `AuthContext`); recargar la página lo vuelve
 * a pedir con la cookie. Cerrar la sesión o cambiar la contraseña la invalida en el
 * servidor al instante. No hay ningún token en `localStorage`.
 */

/** Antes de la cookie, el token de sesión se guardaba acá. Se borra de los navegadores que lo tengan. */
const LEGACY_SESSION_KEY = 'miclub.session';

export function dropLegacySession(): void {
  try {
    localStorage.removeItem(LEGACY_SESSION_KEY);
  } catch {
    // Sin acceso al almacenamiento: no hay nada que borrar.
  }
}

export async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const { headers, ...rest } = init;
  try {
    return await fetch(`/api/auth${path}`, {
      ...rest,
      cache: 'no-store',
      // Solo al propio origen: la cookie no viaja a ningún otro sitio.
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(rest.body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    });
  } catch {
    throw new ApiError(0, 'No hay conexión con el servidor. Probá de nuevo en un minuto.');
  }
}

export const TOO_MANY = 'Demasiados intentos. Esperá unos minutos y probá de nuevo.';

/**
 * Ingresa. La cookie de sesión la pone el servidor en la respuesta; acá no se lee ningún token.
 * `code`: la contraseña está bien pero falta el segundo paso, y todavía no hay sesión.
 */
export async function signInRequest(email: string, password: string): Promise<'done' | 'code'> {
  const response = await call('/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (response.status === 429) throw new ApiError(429, TOO_MANY);
  if (response.status === 401 || response.status === 400) throw new ApiError(401, 'El email o la contraseña no coinciden.');
  if (!response.ok) throw new ApiError(response.status, 'No se pudo ingresar. Probá de nuevo.');
  const body = (await response.json().catch(() => null)) as { twoFactorRedirect?: unknown } | null;
  return body?.twoFactorRedirect === true ? 'code' : 'done';
}

/** JWT de 5 minutos para la sesión de la cookie. 401 si no hay sesión o ya no existe. */
export async function fetchAccessToken(): Promise<string> {
  const response = await call('/token');
  if (response.status === 401 || response.status === 403) throw new ApiError(401, 'Tu sesión venció. Volvé a ingresar.');
  const body = (await response.json().catch(() => null)) as { token?: unknown } | null;
  if (!response.ok || typeof body?.token !== 'string') throw new ApiError(response.status, 'No se pudo renovar la sesión. Probá de nuevo.');
  return body.token;
}

/**
 * Cierra la sesión en el servidor, que borra la cookie. El JavaScript no la puede borrar: si esto falla,
 * la sesión sigue viva y hay que decirlo. Un 401 es que ya no había sesión.
 */
export async function signOutRequest(): Promise<void> {
  // `keepalive`: el pedido termina aunque la persona cierre la pestaña enseguida.
  const response = await call('/sign-out', { method: 'POST', body: '{}', keepalive: true });
  if (!response.ok && response.status !== 401) throw new ApiError(response.status, 'No se pudo cerrar la sesión. Probá de nuevo.');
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
