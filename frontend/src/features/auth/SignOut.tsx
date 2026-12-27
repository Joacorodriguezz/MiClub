import { ExitIcon } from '../../shared/components/icons';
import { Notice } from '../../shared/components/ui';
import { useAction } from '../../shared/hooks/useQuery';
import { useAuth } from './AuthContext';

/** Botón de salir. Espera a que el servidor cierre la sesión: si no pudo, lo dice y la persona sigue adentro. */
export function SignOut({ className = 'link', icon = true }: { className?: string; icon?: boolean }) {
  const { signOut } = useAuth();
  const { run, busy, error } = useAction();
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => void run(signOut)}>{icon && <ExitIcon />}{busy ? 'Saliendo…' : 'Salir'}</button>
      <Notice>{error}</Notice>
    </>
  );
}
