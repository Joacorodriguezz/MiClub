import type { z } from 'zod';
import { REQUEST_TIMEOUT_MS } from './limits';
import type { AiMessage, AiProvider, AiRequest } from './provider';
import { UNTRUSTED_NOTICE } from './untrusted';

export interface Generation<T> {
  value: T | null;
  outcome: 'OK' | 'INVALID' | 'ERROR';
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Pedidos al proveedor: 1, o 2 si hubo que reintentar con la salida inválida. */
  attempts: number;
  error: unknown;
}

const MAX_ECHO_CHARS = 4_000;

function parseJson(text: string): unknown {
  // Algunos modelos envuelven el JSON en una cerca de markdown aunque se les pida que no.
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text.trim());
  return JSON.parse(fenced ? fenced[1]! : text);
}

/** Problemas del esquema sin los valores, para no repetir al modelo datos del archivo. */
function describeProblem(error: unknown, schema: z.ZodType, raw: unknown): string {
  if (error instanceof SyntaxError) return 'No es JSON válido.';
  const result = schema.safeParse(raw);
  if (result.success) return 'No cumple el esquema.';
  return result.error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
    .join('; ');
}

/**
 * Pide al proveedor y valida contra el esquema. Si la salida no sirve, reintenta una sola
 * vez mostrándole al modelo su salida y qué falló. Nunca lanza. Es el mismo camino para
 * cualquier proveedor: así la comparación entre modelos es justa.
 */
export async function generateValidated<T extends z.ZodType>(
  provider: AiProvider,
  request: AiRequest<T>,
  limits: { maxOutputTokens: number },
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Generation<z.infer<T>>> {
  const messages: AiMessage[] = [{ role: 'user', content: `${UNTRUSTED_NOTICE}\n${JSON.stringify(request.input)}` }];
  const result: Generation<z.infer<T>> = {
    value: null, outcome: 'ERROR', inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, attempts: 0, error: null,
  };

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    result.attempts = attempt;
    let completion;
    try {
      completion = await provider.complete({
        system: request.system, messages, schema: request.schema, maxOutputTokens: limits.maxOutputTokens, timeoutMs,
      });
    } catch (error) {
      result.outcome = 'ERROR';
      result.error = error;
      return result;
    }
    result.inputTokens += completion.inputTokens;
    result.outputTokens += completion.outputTokens;
    result.cachedInputTokens += completion.cachedInputTokens;
    // Negativa o corte por tamaño: repetir el pedido no lo arregla.
    if (completion.refused || completion.truncated) {
      result.outcome = 'INVALID';
      return result;
    }

    let raw: unknown = null;
    let failure: unknown = null;
    try {
      raw = parseJson(completion.text);
    } catch (error) {
      failure = error;
    }
    const parsed = failure ? null : request.schema.safeParse(raw);
    if (parsed?.success) {
      result.value = parsed.data;
      result.outcome = 'OK';
      return result;
    }
    result.outcome = 'INVALID';
    if (attempt === 2) return result;
    messages.push(
      { role: 'assistant', content: completion.text.slice(0, MAX_ECHO_CHARS) || '(vacío)' },
      {
        role: 'user',
        content: `Tu respuesta no es válida: ${describeProblem(failure, request.schema, raw)} Respondé de nuevo solo con el JSON corregido, siguiendo el esquema.`,
      },
    );
  }
  return result;
}
