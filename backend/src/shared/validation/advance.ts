import { z } from 'zod';
import { uuid } from './body';

/** Las cuotas que se adelantan. El importe no viaja: lo calcula el servidor. */
export const advanceList = z
  .array(z.object({
    year: z.number().int().min(2000).max(2100),
    month: z.number().int().min(1).max(12),
    personId: uuid.nullable().default(null),
    disciplineId: uuid.nullable().default(null),
  }))
  .min(1)
  .max(200);
