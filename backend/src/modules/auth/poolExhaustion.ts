import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool } from 'pg';

/**
 * Sabe si un pedido se quedó sin conexión a la base (pool agotado, demora al conectar o límite del rol). La librería
 * convierte esas fallas en 500, o en 401 según dónde ocurran; con esta marca se responden como 503 para reintentar.
 */
const current = new AsyncLocalStorage<{ exhausted: boolean; undo: (() => Promise<void>)[] }>();

/** Segundos del `Retry-After` cuando no hay conexión libre. */
export const BUSY_RETRY_SECONDS = 5;

export function watchConnections(pool: Pool): void {
  type Callback = (error: Error | undefined, client: unknown, done: unknown) => void;
  const original = pool.connect.bind(pool) as (callback?: Callback) => Promise<unknown> | void;
  // `pool.query` y la librería pasan por `connect`, con o sin callback.
  pool.connect = ((callback?: Callback) => {
    const request = current.getStore();
    const mark = () => { if (request) request.exhausted = true; };
    if (callback) {
      return original((error, client, done) => {
        if (error) mark();
        callback(error, client, done);
      });
    }
    return (original() as Promise<unknown>).catch((error: unknown) => {
      mark();
      throw error;
    });
  }) as Pool['connect'];
}

/** Si este pedido termina en «sin conexión», `undo` deshace lo que ya había anotado (un intento que no se respondió). */
export function undoIfBusy(undo: () => Promise<void>): void {
  current.getStore()?.undo.push(undo);
}

/** Corre lo anotado con `undoIfBusy`. Sin esperarlo y sin fallar: la base puede seguir ocupada. */
export function undoPending(): void {
  for (const undo of current.getStore()?.undo.splice(0) ?? []) void undo().catch(() => undefined);
}

/** Corre `work` y dice si en algún punto no consiguió conexión. */
export function trackExhaustion<T>(work: (exhausted: () => boolean) => Promise<T>): Promise<T> {
  const state = { exhausted: false, undo: [] as (() => Promise<void>)[] };
  return current.run(state, () => work(() => state.exhausted));
}
