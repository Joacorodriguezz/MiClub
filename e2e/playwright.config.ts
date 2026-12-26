import { defineConfig } from '@playwright/test';

/**
 * Recorrido en el navegador contra el docker compose local (`docker compose up --build`).
 * `E2E_WEB_URL` apunta al frontend; por defecto, el puerto del compose.
 * Todo corre a 390 px de ancho: es el celular desde donde pagan los socios.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_WEB_URL ?? 'http://localhost:5180',
    viewport: { width: 390, height: 844 },
    locale: 'es-AR',
    timezoneId: 'America/Argentina/Buenos_Aires',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium-390', use: { browserName: 'chromium' } }],
});
