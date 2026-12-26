import type { z } from 'zod';

export interface AiRequest<T extends z.ZodType> {
  /** Instrucciones de la tarea. */
  system: string;
  /** Datos ya minimizados. */
  input: unknown;
  schema: T;
}

export interface AiResponse<T> {
  /** Null si la respuesta no cumple el esquema o el modelo no contestó. */
  value: T | null;
  inputTokens: number;
  outputTokens: number;
}

/** Puerto del proveedor de IA. Una sola implementación: `claude.ts`. */
export interface AiProvider {
  model: string;
  generate<T extends z.ZodType>(request: AiRequest<T>): Promise<AiResponse<z.infer<T>>>;
}
