import { describe, expect, it } from 'vitest';
import { createAiProvider } from './config';

const keys = { DEEPSEEK_API_KEY: 'd', ANTHROPIC_API_KEY: 'a' };

describe('createAiProvider', () => {
  it('por defecto es DeepSeek', () => {
    expect(createAiProvider({ ...keys })).toMatchObject({ name: 'deepseek', model: 'deepseek-flash' });
  });

  it('AI_PROVIDER=claude elige Claude y AI_MODEL aplica al proveedor elegido', () => {
    expect(createAiProvider({ ...keys, AI_PROVIDER: 'claude', AI_MODEL: 'claude-sonnet-5-6' })).toMatchObject({ name: 'claude', model: 'claude-sonnet-5-6' });
    expect(createAiProvider({ ...keys, AI_PROVIDER: 'DeepSeek', AI_MODEL: 'deepseek-v4-pro' })).toMatchObject({ name: 'deepseek', model: 'deepseek-v4-pro' });
  });

  it('sin la clave del proveedor elegido no hay IA, aunque haya la del otro', () => {
    expect(createAiProvider({})).toBeNull();
    expect(createAiProvider({ ANTHROPIC_API_KEY: 'a' })).toBeNull();
    expect(createAiProvider({ DEEPSEEK_API_KEY: 'd', AI_PROVIDER: 'claude' })).toBeNull();
  });

  it('off apaga la IA aunque haya claves, y un valor desconocido también', () => {
    expect(createAiProvider({ ...keys, AI_PROVIDER: 'off' })).toBeNull();
    expect(createAiProvider({ ...keys, AI_PROVIDER: 'gpt' })).toBeNull();
  });

  it('DeepSeek no se usa en producción salvo habilitación explícita', () => {
    expect(createAiProvider({ ...keys, NODE_ENV: 'production' })).toBeNull();
    expect(createAiProvider({ ...keys, NODE_ENV: 'production', AI_ALLOW_DEEPSEEK_IN_PRODUCTION: 'si' })).toBeNull();
    expect(createAiProvider({ ...keys, NODE_ENV: 'production', AI_ALLOW_DEEPSEEK_IN_PRODUCTION: 'true' })).toMatchObject({ name: 'deepseek' });
    expect(createAiProvider({ ...keys, NODE_ENV: 'development' })).toMatchObject({ name: 'deepseek' });
  });

  it('Claude sí funciona en producción', () => {
    expect(createAiProvider({ ...keys, NODE_ENV: 'production', AI_PROVIDER: 'claude' })).toMatchObject({ name: 'claude' });
  });
});
