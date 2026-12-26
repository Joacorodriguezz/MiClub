import { z } from 'zod';
import { type AiProvider, AiProviderError, type Completion, type CompletionRequest } from './provider';

/** https://api-docs.deepseek.com/api/create-chat-completion */
const BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';
/** Errores que el proveedor pide reintentar tras una espera breve: https://api-docs.deepseek.com/quick_start/error_codes */
const TRANSIENT = new Set([429, 500, 503]);

const responseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullish() }),
    finish_reason: z.string().nullish(),
  })).min(1),
  usage: z.object({
    prompt_tokens: z.number(),
    completion_tokens: z.number(),
    prompt_cache_hit_tokens: z.number().nullish(),
  }),
});

export interface DeepSeekDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** Null sin `DEEPSEEK_API_KEY`: todo funciona con las reglas y a mano. */
export function createDeepSeekProvider(env: NodeJS.ProcessEnv, deps: DeepSeekDeps = {}): AiProvider | null {
  const apiKey = env.DEEPSEEK_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.AI_MODEL?.trim() || DEFAULT_DEEPSEEK_MODEL;
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function post(body: string, timeoutMs: number): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      let response: Response;
      try {
        response = await doFetch(`${BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        // Sin el mensaje original: puede traer la URL o los encabezados.
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        throw new AiProviderError(timedOut ? 'DeepSeek: tiempo agotado' : 'DeepSeek: sin conexión');
      }
      if (response.ok) return response;
      if (TRANSIENT.has(response.status) && attempt === 1) {
        await sleep(1_000);
        continue;
      }
      throw new AiProviderError(`DeepSeek respondió ${response.status}`, response.status);
    }
  }

  return {
    name: 'deepseek',
    model,
    async complete(request: CompletionRequest): Promise<Completion> {
      // La API exige la palabra "json" en el prompt y un ejemplo de la forma de la salida.
      const jsonSchema = z.toJSONSchema(request.schema) as Record<string, unknown>;
      delete jsonSchema.$schema;
      const system = `${request.system}\n\nRespondé únicamente con un objeto json, sin texto antes ni después, que cumpla este esquema json:\n${JSON.stringify(jsonSchema)}`;
      const body = JSON.stringify({
        model,
        messages: [{ role: 'system', content: system }, ...request.messages],
        response_format: { type: 'json_object' },
        // Sin razonamiento: la tarea es corta y así el costo y la demora son los mínimos.
        thinking: { type: 'disabled' },
        temperature: 0,
        max_tokens: request.maxOutputTokens,
        stream: false,
      });
      const response = await post(body, request.timeoutMs);
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new AiProviderError('DeepSeek: respuesta ilegible');
      }
      const parsed = responseSchema.safeParse(json);
      if (!parsed.success) throw new AiProviderError('DeepSeek: respuesta con forma inesperada');
      const { choices, usage } = parsed.data;
      const choice = choices[0]!;
      return {
        // Si el JSON no es válido, DeepSeek devuelve espacios: llega como texto vacío.
        text: (choice.message.content ?? '').trim(),
        truncated: choice.finish_reason !== 'stop',
        refused: choice.finish_reason === 'content_filter',
        inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens,
        cachedInputTokens: usage.prompt_cache_hit_tokens ?? 0,
      };
    },
  };
}
