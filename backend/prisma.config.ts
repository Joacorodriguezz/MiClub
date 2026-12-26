import { defineConfig } from 'prisma/config';

/**
 * Configuración del CLI de Prisma (migrate, generate). Prisma 7 saca la URL del
 * `schema.prisma`: la API la pasa como adapter al `PrismaClient` (ver
 * `src/infrastructure/database/prismaClient.ts`), y el CLI la lee de acá.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? '',
    // Base descartable para `migrate diff --from-migrations` (solo CI).
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
