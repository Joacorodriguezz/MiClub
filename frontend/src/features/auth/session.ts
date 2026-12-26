import { ApiError } from '../../shared/api/client.ts';

/**
 * Hace un pedido autenticado. Si la API responde 401 (la sesión se cerró en otra pestaña, o el JWT
 * dejó de servir antes de vencer), descarta el token, pide uno nuevo con la cookie y reintenta UNA vez.
 * Si la sesión ya no existe, el pedido del token falla con 401 y la app vuelve a pedir el ingreso, en lugar
 * de quedarse mostrando "Tu sesión venció" hasta que el token en memoria venza solo (hasta 5 minutos).
 * Un 401 se rechaza antes de ejecutar nada: reintentar un POST no lo duplica.
 */
export async function callWithSession<T>(
  call: (token: string) => Promise<T>,
  tokens: { get: () => Promise<string>; forget: () => void },
): Promise<T> {
  try {
    return await call(await tokens.get());
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) throw error;
    tokens.forget();
    return call(await tokens.get());
  }
}

/** ¿El token renovado es de la persona que la pantalla ya muestra? Si ingresó otra en otra pestaña, no. */
export function sameUser(session: { user: { id: string } } | null | undefined, userId: string): boolean {
  return session?.user.id === userId;
}
