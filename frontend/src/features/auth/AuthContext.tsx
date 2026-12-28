import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, request, type RequestOptions } from '../../shared/api/client';
import { useQuery } from '../../shared/hooks/useQuery';
import type { Club } from '../../shared/types/api';
import { markEntry } from './entry';
import { dropLegacySession, fetchAccessToken, signInRequest, signOutRequest } from './identity';
import { callWithSession, sameUser } from './session';
import './auth.css';
import { finishSignIn, type CodeKind } from './twoFactor';
import { isFresh, readClaims } from './token';

const CLUB_KEY = 'miclub.club';

export interface SessionUser { id: string; email: string }
interface Auth {
  /** undefined mientras se lee la sesión guardada. */
  session: { user: SessionUser } | null | undefined;
  /** `code`: falta el segundo paso (`enterCode`). */
  signIn: (email: string, password: string) => Promise<'done' | 'code'>;
  enterCode: (kind: CodeKind, code: string, trustDevice: boolean) => Promise<void>;
  /** Termina cuando el servidor cerró la sesión. Si no pudo, falla y la sesión sigue abierta. */
  signOut: () => Promise<void>;
  /** JWT vigente: lo renueva si le quedan menos de 30 segundos. */
  getToken: () => Promise<string>;
  /** Descarta el JWT en memoria: el próximo `getToken` pide uno nuevo con la cookie (o cierra la sesión si ya no existe). */
  forgetToken: () => void;
}
const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Auth['session']>(undefined);
  const cached = useRef<{ token: string; exp: number } | null>(null);
  const renewing = useRef<Promise<string> | null>(null);

  const drop = useCallback(() => {
    cached.current = null;
    renewing.current = null;
    setSession(null);
  }, []);

  const getToken = useCallback(async () => {
    const current = cached.current;
    if (current && isFresh(current.exp, Date.now())) return current.token;
    // El JWT vive solo en memoria. Sin él (primera carga, recarga de la página) se pide con la cookie de sesión.
    // Varios pedidos a la vez comparten una sola renovación.
    renewing.current ??= fetchAccessToken()
      .then((token) => {
        const claims = readClaims(token);
        if (!claims) throw new ApiError(401, 'Tu sesión venció. Volvé a ingresar.');
        cached.current = { token, exp: claims.exp };
        // Si en otra pestaña ingresó otra persona, la cookie ya es de ella: la pantalla pasa a ser de ella (no mezcla datos).
        setSession((previous) => (sameUser(previous, claims.sub) ? previous : { user: { id: claims.sub, email: claims.email } }));
        return token;
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) drop();
        throw error;
      })
      .finally(() => { renewing.current = null; });
    return renewing.current;
  }, [drop]);

  // Al abrir (o recargar) la app: la cookie de sesión, si hay, devuelve un JWT; si no, 401 y se pide ingresar.
  useEffect(() => {
    dropLegacySession();
    getToken().catch(() => undefined);
  }, [getToken]);

  const forgetToken = useCallback(() => { cached.current = null; }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const result = await signInRequest(email.trim(), password);
    if (result === 'code') return result;
    markEntry();
    cached.current = null;
    await getToken();
    return result;
  }, [getToken]);

  const enterCode = useCallback(async (kind: CodeKind, code: string, trustDevice: boolean) => {
    await finishSignIn(kind, code, trustDevice);
    markEntry();
    cached.current = null;
    await getToken();
  }, [getToken]);

  const signOut = useCallback(async () => {
    // Primero el servidor: si la pantalla dijera «saliste» antes, una navegación enseguida cortaría el pedido
    // y la cookie quedaría viva.
    await signOutRequest();
    // Un JWT pedido antes de salir puede estar por llegar: se espera para que no vuelva a abrir la sesión.
    await renewing.current?.catch(() => undefined);
    drop();
  }, [drop]);

  const value = useMemo(() => ({ session, signIn, enterCode, signOut, getToken, forgetToken }), [session, signIn, enterCode, signOut, getToken, forgetToken]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('Falta AuthProvider');
  return auth;
}

/** Llamadas autenticadas. El JWT se pide en cada una: se renueva solo antes de vencer. */
export function useRequest(clubId: string | null) {
  const inClub = useClubRequest();
  return useCallback((path: string, options?: RequestOptions) => inClub(clubId, path, options), [inClub, clubId]);
}

/** Igual, eligiendo el club en cada llamada. */
export function useClubRequest() {
  const { getToken, forgetToken } = useAuth();
  return useCallback(
    (clubId: string | null, path: string, options?: RequestOptions) =>
      callWithSession((token) => request(path, options, { token, clubId }), { get: getToken, forget: forgetToken }),
    [getToken, forgetToken],
  );
}

interface ClubContextValue {
  club: Club;
  clubs: Club[];
  selectClub: (id: string) => void;
  reloadClubs: () => void;
  api: <T>(path: string, options?: RequestOptions) => Promise<T>;
  raw: (path: string, options?: RequestOptions) => Promise<Response>;
}
const ClubContext = createContext<ClubContextValue | null>(null);

/** Carga los clubes de la persona. Sin ninguno, muestra `empty` (crear el primero). */
export function ClubProvider({ children, empty, fallback }: {
  children: ReactNode;
  empty: (created: (id: string) => void) => ReactNode;
  fallback: (query: { error: string; reload: () => void }) => ReactNode;
}) {
  const { session } = useAuth();
  const [selected, setSelected] = useState(() => localStorage.getItem(CLUB_KEY));
  const requestAsUser = useRequest(null);
  const query = useQuery(session ? `clubs:${session.user.id}` : null, async (signal) =>
    ((await (await requestAsUser('/me/organizations', { signal })).json()) as { organizations: Club[] }).organizations);
  const clubs = query.data;
  const club = clubs?.find((c) => c.id === selected) ?? clubs?.[0] ?? null;
  const raw = useRequest(club?.id ?? null);
  const { reload } = query;

  const selectClub = useCallback((id: string) => {
    localStorage.setItem(CLUB_KEY, id);
    setSelected(id);
  }, []);
  const api = useCallback(
    async <T,>(path: string, options?: RequestOptions) => (await (await raw(path, options)).json()) as T,
    [raw],
  );
  const value = useMemo(
    () => (club && clubs ? { club, clubs, selectClub, reloadClubs: reload, api, raw } : null),
    [club, clubs, selectClub, reload, api, raw],
  );
  if (!clubs) return fallback(query);
  if (!value) return empty((id) => { selectClub(id); reload(); });
  return <ClubContext.Provider value={value}>{children}</ClubContext.Provider>;
}

export function useClub(): ClubContextValue {
  const club = useContext(ClubContext);
  if (!club) throw new Error('Falta ClubProvider');
  return club;
}

/** Consulta del club actual. Cambiar de club vuelve a pedir todo. */
export function useClubQuery<T>(path: string | null) {
  const { club, api } = useClub();
  return useQuery<T>(path === null ? null : `${club.id}:${path}`, (signal) => api<T>(path!, { signal }));
}
