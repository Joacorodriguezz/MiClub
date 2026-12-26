import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type ClaudeClient, createClaudeProvider } from './claude';
import type { CompletionRequest } from './provider';

const schema = z.object({ candidate: z.number().int() });
const request: CompletionRequest = {
  system: 'Elegí', messages: [{ role: 'user', content: 'datos' }], schema, maxOutputTokens: 300, timeoutMs: 5_000,
};

function setup(reply: unknown) {
  const calls: { params: Record<string, unknown>; options: unknown }[] = [];
  const client: ClaudeClient = {
    beta: {
      messages: {
        create: async (params: never, options?: never) => {
          calls.push({ params: params as Record<string, unknown>, options });
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    },
  };
  return { provider: createClaudeProvider({ ANTHROPIC_API_KEY: 'sk-ant-prueba' }, client)!, calls };
}

const message = (text: string, stop = 'end_turn') => ({
  stop_reason: stop, content: [{ type: 'text', text }], usage: { input_tokens: 50, output_tokens: 8 },
});

describe('Claude', () => {
  it('sin clave no hay proveedor; con clave usa claude-opus-5-6 salvo AI_MODEL', () => {
    expect(createClaudeProvider({})).toBeNull();
    expect(createClaudeProvider({ ANTHROPIC_API_KEY: 'k' })!.model).toBe('claude-opus-5-6');
    expect(createClaudeProvider({ ANTHROPIC_API_KEY: 'k', AI_MODEL: 'claude-haiku-5-5' })!.model).toBe('claude-haiku-5-5');
  });

  it('pide salida estructurada con el esquema, el tope de tokens y el timeout', async () => {
    const { provider, calls } = setup(message('{"candidate":1}'));
    const completion = await provider.complete(request);
    expect(calls[0]!.params).toMatchObject({ model: 'claude-opus-5-6', max_tokens: 300, system: 'Elegí', messages: request.messages });
    expect((calls[0]!.params.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    expect(calls[0]!.options).toEqual({ timeout: 5_000 });
    expect(completion).toEqual({
      text: '{"candidate":1}', truncated: false, refused: false, inputTokens: 50, outputTokens: 8, cachedInputTokens: 0,
    });
  });

  it('distingue negativa y corte por tamaño', async () => {
    expect(await setup(message('', 'refusal')).provider.complete(request)).toMatchObject({ refused: true, truncated: false });
    expect(await setup(message('{"cand', 'max_tokens')).provider.complete(request)).toMatchObject({ refused: false, truncated: true });
  });

  it('un error del SDK sale sin el mensaje original', async () => {
    const error = Object.assign(new Error('pedido con datos del club'), { status: 529 });
    const failure = (await setup(error).provider.complete(request).catch((e: unknown) => e)) as Error;
    expect(failure.message).toBe('Claude respondió 529');
  });
});
