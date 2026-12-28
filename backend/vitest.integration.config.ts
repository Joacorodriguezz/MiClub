import { defineConfig } from 'vitest/config';

/**
 * Tests de integración: requieren un Postgres con las migraciones aplicadas
 * (`DATABASE_URL`). Se corren con `npm run test:integration`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.integration.test.ts'],
    cache: false,
    // Postgres real y contraseñas verificadas de verdad: con 5 s por defecto fallan por lentitud en una máquina cargada.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Comparten una sola base (y la tabla de claves JWKS, que la prueba de rotación vacía): de a un archivo.
    fileParallelism: false,
    // El outbox de mails solo existe con MAIL_TRANSPORT=outbox explícito: los tests lo piden a propósito.
    env: { MAIL_TRANSPORT: 'outbox' },
  },
});
