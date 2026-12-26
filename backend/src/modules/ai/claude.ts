import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { AiProvider } from './provider';

const TIMEOUT_MS = 90_000;
const MAX_TOKENS = 16_000;

/** Null sin `ANTHROPIC_API_KEY`: todo funciona con las reglas y a mano. */
export function createClaudeProvider(env: NodeJS.ProcessEnv): AiProvider | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  const model = env.AI_MODEL?.trim() || 'claude-opus-5-6';
  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 1 });

  return {
    model,
    async generate({ system, input, schema }) {
      const response = await client.beta.messages.create({
        model,
        max_tokens: MAX_TOKENS,
        system,
        messages: [{ role: 'user', content: JSON.stringify(input) }],
        output_config: { effort: 'low', format: betaZodOutputFormat(schema) },
        // Si el modelo declina el pedido, el servidor lo deriva a otro modelo.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      const usage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
      if (response.stop_reason !== 'end_turn') return { value: null, ...usage };
      const text = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return { value: null, ...usage };
      }
      const parsed = schema.safeParse(raw);
      return { value: parsed.success ? parsed.data : null, ...usage };
    },
  };
}
