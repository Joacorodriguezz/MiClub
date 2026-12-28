import type { z } from 'zod';

export type AiProviderName = 'deepseek' | 'claude';

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Lo que pide una tarea. Es igual para cualquier proveedor. */
export interface AiRequest<T extends z.ZodType> {
  /** Instrucciones de la tarea. */
  system: string;
  /** Datos ya minimizados. Son no confiables: texto escrito por terceros. */
  input: unknown;
  schema: T;
  /**
   * Guardar la respuesta del modelo para no pagarla dos veces. Apagarlo cuando la respuesta
   * pueda nombrar a una persona.
   */
  cacheResult?: boolean;
}

/** Un pedido de bajo nivel al proveedor, ya armado por `generateValidated`. */
export interface CompletionRequest {
  system: string;
  messages: AiMessage[];
  /** El proveedor lo usa para pedir JSON; la validación la hace `generateValidated`. */
  schema: z.ZodType;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface Completion {
  text: string;
  /** Cortada por el límite de tokens (o por otra razón que no sea terminar). */
  truncated: boolean;
  /** El modelo se negó a contestar. */
  refused: boolean;
  inputTokens: number;
  outputTokens: number;
  /** Parte de `inputTokens` que salió de la caché de prompts del proveedor. */
  cachedInputTokens: number;
}

/**
 * Puerto del proveedor de IA: solo lo que el código usa de verdad. Hay dos implementaciones
 * (`deepseek.ts`, `claude.ts`); el reintento, la validación del esquema, el costo y el
 * presupuesto son iguales para las dos y viven en `generate.ts` y `ai.service.ts`.
 */
export interface AiProvider {
  readonly name: AiProviderName;
  readonly model: string;
  complete(request: CompletionRequest): Promise<Completion>;
}

/** Falla del proveedor sin datos del pedido: solo estado HTTP y tipo. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}
