import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDeepSeekProvider } from './deepseek';
import { AiProviderError, type CompletionRequest } from './provider';

const KEY = 'sk-clave-de-prueba';
const schema = z.object({ candidate: z.number().int(), reason: z.string() });
const request: CompletionRequest = {
  system: 'Elegí', messages: [{ role: 'user', content: 'datos' }], schema, maxOutputTokens: 300, timeoutMs: 5_000,
};

// Respuestas grabadas con la forma documentada en https://api-docs.deepseek.com/api/create-chat-completion
const ok = (content: string | null, finish = 'stop') =>
  new Response(JSON.stringify({
    id: 'x', choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 20 },
  }), { status: 200 });
const status = (code: number) => new Response(JSON.stringify({ error: { message: `detalle con ${KEY}`, type: 'x' } }), { status: code });

function setup(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('sin más respuestas');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  const provider = createDeepSeekProvider({ DEEPSEEK_API_KEY: KEY }, { fetch: fetchFake, sleep: async () => undefined })!;
  return { provider, calls };
}

describe('DeepSeek', () => {
  it('sin clave no hay proveedor', () => {
    expect(createDeepSeekProvider({})).toBeNull();
    expect(createDeepSeekProvider({ DEEPSEEK_API_KEY: '  ' })).toBeNull();
  });

  it('usa deepseek-flash por defecto y AI_MODEL si está', () => {
    expect(createDeepSeekProvider({ DEEPSEEK_API_KEY: KEY })!.model).toBe('deepseek-flash');
    expect(createDeepSeekProvider({ DEEPSEEK_API_KEY: KEY, AI_MODEL: 'deepseek-v4-pro' })!.model).toBe('deepseek-v4-pro');
  });

  it('arma el pedido documentado: JSON, sin razonamiento, tope de tokens y la clave en el encabezado', async () => {
    const { provider, calls } = setup(ok('{"candidate":2,"reason":"ok"}'));
    const completion = await provider.complete(request);
    expect(calls[0]!.url).toBe('https://api.deepseek.com/chat/completions');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(calls[0]!.init.body as string);
    expect(body).toMatchObject({
      model: 'deepseek-flash', response_format: { type: 'json_object' }, thinking: { type: 'disabled' }, max_tokens: 300, stream: false,
    });
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('json');
    expect(body.messages[0].content).toContain('"candidate"');
    expect(body.messages[1]).toEqual({ role: 'user', content: 'datos' });
    expect(completion).toEqual({
      text: '{"candidate":2,"reason":"ok"}', truncated: false, refused: false, inputTokens: 120, outputTokens: 20, cachedInputTokens: 100,
    });
  });

  it('contenido en blanco o corte por largo se informan, no se ocultan', async () => {
    const blank = await setup(ok('     ')).provider.complete(request);
    expect(blank.text).toBe('');
    const cut = await setup(ok('{"candidate":', 'length')).provider.complete(request);
    expect(cut.truncated).toBe(true);
  });

  it('reintenta una vez ante 429, 500 o 503 y no más', async () => {
    const { provider, calls } = setup(status(503), ok('{"candidate":0,"reason":"x"}'));
    expect((await provider.complete(request)).text).toContain('candidate');
    expect(calls).toHaveLength(2);
    const twice = setup(status(429), status(429), ok('{}'));
    await expect(twice.provider.complete(request)).rejects.toMatchObject({ status: 429 });
    expect(twice.calls).toHaveLength(2);
  });

  it('401, 402 y 400 fallan sin reintentar, y el error no repite la clave ni el cuerpo', async () => {
    for (const code of [400, 401, 402, 422]) {
      const { provider, calls } = setup(status(code));
      const error = await provider.complete(request).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AiProviderError);
      expect((error as AiProviderError).status).toBe(code);
      expect((error as Error).message).not.toContain(KEY);
      expect(calls).toHaveLength(1);
    }
  });

  it('un corte de red o un timeout dan un error sin detalles internos', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    await expect(setup(timeout).provider.complete(request)).rejects.toThrow('tiempo agotado');
    await expect(setup(new TypeError(`fetch failed https://api.deepseek.com Bearer ${KEY}`)).provider.complete(request)).rejects.toThrow('sin conexión');
  });

  it('una respuesta con otra forma es un error', async () => {
    await expect(setup(new Response('{"hola":1}', { status: 200 })).provider.complete(request)).rejects.toThrow('forma inesperada');
    await expect(setup(new Response('<html>', { status: 200 })).provider.complete(request)).rejects.toThrow('ilegible');
  });
});
