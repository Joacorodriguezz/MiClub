import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, request, type RequestOptions } from '../../shared/api/client';
import { useQuery } from '../../shared/hooks/useQuery';
import type { Club } from '../../shared/types/api';
import { createSupabase, readSupabaseConfig } from './supabase';

const CLUB_KEY = 'miclub.club';

interface Auth {
  supabase: SupabaseClient | null;
  /** undefined mientras se lee la sesión guardada. */
  session: Session | null | undefined;
  /** La persona llegó por el link de recuperación y tiene que elegir una contraseña. */
  recovering: boolean;
  finishRecovery: () => void;
}
const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const supabase = useMemo(() => {
    const config = readSupabaseConfig();
    return config && createSupabase(config);
  }, []);
  const [session, setSession] = useState<Session | null | undefined>(supabase ? undefined : null);
  const [recovering, setRecovering] = useState(false);
  useEffect(() => {
    const subscription = supabase?.auth.onAuthStateChange((event, current) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true);
      setSession(current);
    }).data.subscription;
    return () => subscription?.unsubscribe();
  }, [supabase]);
  const finishRecovery = useCallback(() => setRecovering(false), []);
  const value = useMemo(() => ({ supabase, session, recovering, finishRecovery }), [supabase, session, recovering, finishRecovery]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('Falta AuthProvider');
  return auth;
}

/** Llamadas autenticadas. El token se pide en cada una: Supabase lo renueva solo. */
export function useRequest(clubId: string | null) {
  const { supabase } = useAuth();
  return useCallback(
    async (path: string, options?: RequestOptions) => {
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new ApiError(401, 'Tu sesión venció. Volvé a ingresar.');
      return request(path, options, { token, clubId });
    },
    [supabase, clubId],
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
