import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { type AiProvider, AiProviderError, type Completion, type CompletionRequest } from './provider';

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6';

/** Lo único que se usa del SDK: permite reemplazarlo en los tests. */
export interface ClaudeClient {
  beta: { messages: { create: (params: never, options?: never) => Promise<unknown> } };
}

interface ClaudeResponse {
  stop_reason: string | null;
  content: { type: string; text?: string }[];
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null };
}

/** Null sin `ANTHROPIC_API_KEY`: todo funciona con las reglas y a mano. */
export function createClaudeProvider(env: NodeJS.ProcessEnv, client?: ClaudeClient): AiProvider | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.AI_MODEL?.trim() || DEFAULT_CLAUDE_MODEL;
  const sdk = client ?? (new Anthropic({ apiKey, maxRetries: 1 }) as unknown as ClaudeClient);

  return {
    name: 'claude',
    model,
    async complete(request: CompletionRequest): Promise<Completion> {
      let response: ClaudeResponse;
      try {
        response = (await sdk.beta.messages.create(
          {
            model,
            max_tokens: request.maxOutputTokens,
            system: request.system,
            messages: request.messages,
            output_config: { effort: 'low', format: betaZodOutputFormat(request.schema as never) },
            // Si el modelo declina el pedido, el servidor lo deriva a otro modelo.
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
          } as never,
          { timeout: request.timeoutMs } as never,
        )) as ClaudeResponse;
      } catch (error) {
        // Solo el estado: el mensaje del SDK puede traer partes del pedido.
        const status = (error as { status?: number }).status ?? null;
        throw new AiProviderError(status ? `Claude respondió ${status}` : 'Claude: sin respuesta', status);
      }
      return {
        text: response.content.map((block) => (block.type === 'text' ? (block.text ?? '') : '')).join(''),
        truncated: response.stop_reason !== 'end_turn' && response.stop_reason !== 'refusal',
        refused: response.stop_reason === 'refusal',
        inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0),
        outputTokens: response.usage.output_tokens,
        cachedInputTokens: response.usage.cache_read_input_tokens ?? 0,
      };
    },
  };
}
