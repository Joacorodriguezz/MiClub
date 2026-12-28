import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { RequestOptions } from '../../shared/api/client';
import { useQuery } from '../../shared/hooks/useQuery';
import type { MemberClub } from '../../shared/types/api';
import { useAuth, useRequest } from './AuthContext';

const KEY = 'miclub.socio.club';
/** Dura lo que la pestaña: al volver de pagar, la familia elegida es la misma. */
const ACCOUNT_KEY = 'miclub.socio.cuenta';

interface MemberContextValue {
  club: MemberClub;
  clubs: MemberClub[];
  selectClub: (id: string) => void;
  /** Cuenta elegida: alguien puede tener a su cargo más de una familia. Vale para todas las pantallas. */
  accountId: string | null;
  selectAccount: (id: string) => void;
  api: <T>(path: string, options?: RequestOptions) => Promise<T>;
}
const MemberContext = createContext<MemberContextValue | null>(null);

/** Clubes donde la cuenta está vinculada a una persona del padrón (cuenta del socio). */
export function MemberProvider({ children, empty, fallback }: {
  children: ReactNode;
  empty: ReactNode;
  fallback: (query: { error: string; reload: () => void }) => ReactNode;
}) {
  const { session } = useAuth();
  const [accountId, setAccountId] = useState(() => sessionStorage.getItem(ACCOUNT_KEY));
  const selectAccount = useCallback((id: string) => { sessionStorage.setItem(ACCOUNT_KEY, id); setAccountId(id); }, []);
  const [selected, setSelected] = useState(() => localStorage.getItem(KEY));
  const asUser = useRequest(null);
  const query = useQuery(session ? `member-clubs:${session.user.id}` : null, async (signal) =>
    ((await (await asUser('/me/member-clubs', { signal })).json()) as { clubs: MemberClub[] }).clubs);
  const clubs = query.data;
  const club = clubs?.find((c) => c.id === selected) ?? clubs?.[0] ?? null;
  const raw = useRequest(club?.id ?? null);
  const api = useCallback(async <T,>(path: string, options?: RequestOptions) => (await (await raw(path, options)).json()) as T, [raw]);
  const selectClub = useCallback((id: string) => { localStorage.setItem(KEY, id); setSelected(id); }, []);
  const value = useMemo(() => (club && clubs ? { club, clubs, selectClub, accountId, selectAccount, api } : null), [club, clubs, selectClub, accountId, selectAccount, api]);
  if (!clubs) return fallback(query);
  if (!value) return empty;
  return <MemberContext.Provider value={value}>{children}</MemberContext.Provider>;
}

export function useMember(): MemberContextValue {
  const value = useContext(MemberContext);
  if (!value) throw new Error('Falta MemberProvider');
  return value;
}

/** Consulta del club actual del socio. Cambiar de club vuelve a pedir todo. */
export function useMemberQuery<T>(path: string | null) {
  const { club, api } = useMember();
  return useQuery<T>(path === null ? null : `${club.id}:${path}`, (signal) => api<T>(path!, { signal }));
}
