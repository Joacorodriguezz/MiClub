import { log } from '../../infrastructure/logging/logger';
import { createClaudeProvider } from './claude';
import { createDeepSeekProvider } from './deepseek';
import type { AiProvider } from './provider';

/**
 * Elige el proveedor por entorno.
 * - `AI_PROVIDER`: `deepseek` (por defecto), `claude` u `off`.
 * - `AI_MODEL`: modelo del proveedor elegido; si falta, el de cada implementación.
 * - Sin la clave de ese proveedor, devuelve null: todo sigue con reglas y a mano.
 * - DeepSeek solo se usa con datos inventados: con `NODE_ENV=production` queda apagado salvo
 *   `AI_ALLOW_DEEPSEEK_IN_PRODUCTION=true`.
 * Nunca lanza: una configuración mala apaga la IA, no la API.
 */
export function createAiProvider(env: NodeJS.ProcessEnv = process.env): AiProvider | null {
  const choice = (env.AI_PROVIDER?.trim().toLowerCase() || 'deepseek');
  if (choice === 'off') return null;
  if (choice === 'claude') return createClaudeProvider(env);
  if (choice !== 'deepseek') {
    log({ level: 'error', msg: `AI_PROVIDER inválido ("${choice.slice(0, 20)}"): la IA queda apagada` });
    return null;
  }
  if (!env.DEEPSEEK_API_KEY?.trim()) return null;
  if (env.NODE_ENV === 'production' && env.AI_ALLOW_DEEPSEEK_IN_PRODUCTION !== 'true') {
    log({ level: 'warn', msg: 'DeepSeek está pensado para datos inventados: apagado en producción (AI_ALLOW_DEEPSEEK_IN_PRODUCTION)' });
    return null;
  }
  return createDeepSeekProvider(env);
}
