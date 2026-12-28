import { useCallback, useState, type ReactNode } from 'react';
import { Dialog } from '../../shared/components/Dialog';
import { openCheckoutsIn } from './openCheckouts';

interface Asking { message: string; answer: (yes: boolean) => void }

/**
 * Cambios en el medio de cobro que la API frena mientras haya cobros abiertos (409 con `openCheckouts`).
 * `guard` hace el pedido; si lo frena, muestra cuántos son y, si la persona confirma, lo repite con `?confirm=true`.
 * Devuelve null si prefirió no seguir. `dialog` va en algún lugar de la pantalla.
 */
export function useOpenCheckouts({ title, action }: { title: string; action: string }): {
  guard: <T>(send: (query: '' | '?confirm=true') => Promise<T>) => Promise<T | null>; dialog: ReactNode;
} {
  const [asking, setAsking] = useState<Asking | null>(null);
  const guard = useCallback(async <T,>(send: (query: '' | '?confirm=true') => Promise<T>): Promise<T | null> => {
    try {
      return await send('');
    } catch (error) {
      if (openCheckoutsIn(error) === null) throw error;
      const yes = await new Promise<boolean>((answer) => setAsking({ message: (error as Error).message, answer }));
      setAsking(null);
      return yes ? send('?confirm=true') : null;
    }
  }, []);
  const dialog = asking && (
    <Dialog title={title} onClose={() => asking.answer(false)}>
      <p>{asking.message}</p>
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={() => asking.answer(false)}>Cancelar</button>
        <button type="button" className="danger" onClick={() => asking.answer(true)}>{action}</button>
      </div>
    </Dialog>
  );
  return { guard, dialog };
}
