import type { PrismaClient } from '@prisma/client';
import { createPrismaClient } from './prismaClient';

/**
 * Cliente Prisma de proceso. Lee DATABASE_URL del entorno.
 * GET /health no lo importa: el proceso puede levantar sin DB.
 * GET /ready lo carga recién cuando llega el request.
 */
const globalForPrisma = globalThis as typeof globalThis & { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? createPrismaClient(process.env.DATABASE_URL);

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
