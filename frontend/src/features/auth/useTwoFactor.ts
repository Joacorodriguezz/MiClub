import { useQuery } from '../../shared/hooks/useQuery';
import { useAuth } from './AuthContext';
import { readTwoFactor } from './twoFactor';

/** Estado del ingreso en dos pasos de quien está usando la app. `offered`: hay algo para mostrarle. */
export function useTwoFactor() {
  const { session } = useAuth();
  const query = useQuery(session ? `two-factor:${session.user.id}` : null, readTwoFactor);
  return { query, offered: query.data !== null && (query.data.available || query.data.enabled) };
}
