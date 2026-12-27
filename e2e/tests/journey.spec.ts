import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Cuentas de DEMOSTRACIÓN del seed (datos inventados, solo entorno local). La contraseña no
 * está en el repo: sale de `DEMO_PASSWORD` o del `.env` de la raíz (`npm run local:init`).
 */
function demoPassword(): string {
  const fromEnv = process.env.DEMO_PASSWORD?.trim();
  if (fromEnv) return fromEnv;
  const file = join(__dirname, '..', '..', '.env');
  const line = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith('DEMO_PASSWORD=')) : undefined;
  const value = line?.slice('DEMO_PASSWORD='.length).trim();
  if (!value) throw new Error('Falta DEMO_PASSWORD: definila o corré `npm run local:init` en la raíz del repo.');
  return value;
}
const PASSWORD = demoPassword();
const FAMILY = 'familia.ibarra@demo.miclub.test';
const OWNER = 'dueno.alerces@demo.miclub.test';

async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto('/ingresar');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
}

/**
 * La CSP de nginx (`default-src 'self'`, sin `unsafe-inline` en scripts) no puede romper nada de la app:
 * el navegador deja un error en la consola por cada recurso o estilo que bloquea. Ninguno debe aparecer.
 */
const violations: string[] = [];
test.beforeEach(({ page }) => {
  violations.length = 0;
  page.on('console', (message) => { if (/Content[- ]Security[- ]Policy/i.test(message.text())) violations.push(message.text()); });
  page.on('pageerror', (error) => { if (/Content[- ]Security[- ]Policy/i.test(error.message)) violations.push(error.message); });
});
test.afterEach(() => {
  expect(violations, 'la CSP bloqueó algo').toEqual([]);
});

/** A 390 px nada debe desbordar a los costados. */
async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, 'desborda horizontalmente').toBeLessThanOrEqual(0);
}

test('el socio ingresa, ve su deuda y empieza a pagar', async ({ page }) => {
  await login(page, FAMILY);
  await expect(page).toHaveURL(/\/socio$/);
  await expect(page.getByRole('heading', { name: /Ibarra/ })).toBeVisible();
  // La familia con dos hijos: los tres nombres en una sola cuenta.
  await expect(page.getByTestId('people')).toContainText('Marcela');
  await expect(page.getByTestId('people')).toContainText('Tomás');
  await expect(page.getByTestId('people')).toContainText('Lola');
  // Debe cuotas: aparecen como cupones y hay un total.
  await expect(page.getByText('Total')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: 'test-results/socio-inicio-390.png', fullPage: true });

  await page.getByRole('button', { name: 'Pagar con Mercado Pago' }).click();
  await expect(page).toHaveURL(/\/pago-simulado/);
  await expect(page.getByRole('heading', { name: 'Pago simulado' })).toBeVisible();
  await expect(page.getByText('no es Mercado Pago y no se cobra nada')).toBeVisible();
  await expectNoHorizontalScroll(page);

  // Volver mantiene la sesión; sus pagos están en su pantalla.
  await page.getByRole('link', { name: 'Volver a mis cuotas' }).click();
  await expect(page.getByRole('heading', { name: /Ibarra/ })).toBeVisible();
  await page.getByRole('link', { name: 'Mis pagos' }).click();
  await expect(page.getByRole('heading', { name: 'Mis pagos' })).toBeVisible();
});

test('el dueño invita a un socio, que acepta y ve solo lo suyo', async ({ page, browser }) => {
  const invited = `e2e-${Date.now()}@demo.miclub.test`;
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);

  // Elige un socio del padrón y abre su acceso.
  await page.goto('/cuentas?buscar=Acosta');
  await page.getByText(/^Acosta,/).first().click();
  await expect(page.getByRole('heading', { name: /Acosta/ })).toBeVisible();
  await page.getByRole('button', { name: 'Acceso del socio' }).first().click();
  await page.getByLabel('Email de quien va a ver las cuotas').fill(invited);
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  const link = await page.getByLabel('Link de la invitación').inputValue();
  expect(link).toMatch(/\/invitacion#[\w-]{40,}$/);
  await expectNoHorizontalScroll(page);

  // La persona invitada abre el link en un navegador limpio y define su contraseña.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const guest = await context.newPage();
    await guest.goto(link);
    await expect(guest.getByRole('heading', { name: 'Te invitaron a MiClub' })).toBeVisible();
    await expect(guest.getByText(invited)).toBeVisible();
    await guest.getByLabel('Elegí tu contraseña').fill('una-clave-propia-2026');
    await guest.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
    await expect(guest).toHaveURL(/\/socio$/);
    await expect(guest.getByRole('heading', { name: /Acosta/ })).toBeVisible();
    // Solo ve lo suyo: nada de la familia Ibarra ni de otros socios.
    await expect(guest.locator('body')).not.toContainText('Ibarra');
    await expect(guest.getByText('Administrar')).toHaveCount(0);
    await expectNoHorizontalScroll(guest);
    await guest.screenshot({ path: 'test-results/invitado-390.png', fullPage: true });

    // El link ya no sirve: un solo uso.
    await guest.goto(link);
    await expect(guest.getByText(/no es válida o venció/)).toBeVisible();
    // Y sus rutas de administración no le abren nada.
    await guest.goto('/cuentas');
    await expect(guest.getByText('Socios', { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('la sesión es una cookie HttpOnly que sobrevive a recargar, y no hay ningún token al alcance del JavaScript', async ({ page, context }) => {
  await login(page, FAMILY);
  await expect(page).toHaveURL(/\/socio$/);

  const cookie = (await context.cookies()).find((c) => c.name.endsWith('session_token'));
  expect(cookie, 'cookie de sesión').toBeTruthy();
  expect(cookie!.httpOnly).toBe(true);
  expect(cookie!.sameSite).toBe('Lax');

  // El JavaScript de la página no ve la cookie ni guarda ningún token (ni de sesión ni JWT).
  const exposed = await page.evaluate(() => ({
    cookies: document.cookie,
    storage: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  }));
  expect(exposed.cookies).not.toContain('session_token');
  expect(exposed.storage).not.toMatch(/eyJ[\w-]+\.[\w-]+\.[\w-]*/);
  expect(exposed.storage).not.toContain(decodeURIComponent(cookie!.value).split('.')[0]!);
  expect(exposed.storage).not.toContain('miclub.session');

  // Recargar mantiene la sesión: el JWT en memoria se vuelve a pedir con la cookie.
  await page.reload();
  await expect(page).toHaveURL(/\/socio$/);
  await expect(page.getByRole('heading', { name: /Ibarra/ })).toBeVisible();

  // Cerrar la sesión borra la cookie: recargar vuelve a pedir ingreso.
  await page.getByRole('button', { name: /salir/i }).first().click();
  await expect(page).toHaveURL(/\/ingresar/);
  await page.goto('/socio');
  await expect(page).toHaveURL(/\/ingresar/);
});

test('la página trae la CSP y los encabezados de seguridad, también en los pedidos a la API', async ({ page, request }) => {
  const response = await page.goto('/ingresar');
  const csp = response!.headers()['content-security-policy']!;
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp.split(';').find((d) => d.trim().startsWith('script-src'))).not.toMatch(/unsafe-/);
  expect(response!.headers()['x-content-type-options']).toBe('nosniff');
  expect(response!.headers()['referrer-policy']).toBe('no-referrer');
  // La API responde por el mismo origen, con sus propios encabezados (sin duplicar los de nginx).
  const api = await request.get('/api/health');
  expect(api.status()).toBe(200);
  expect(api.headers()['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
});

test('cada persona del equipo ve solo lo que el dueño le dio, y el cambio rige al instante', async ({ page, browser }) => {
  const COLLECTOR = 'cobrador.alerces@demo.miclub.test';
  const TREASURER = 'tesoreria.alerces@demo.miclub.test';
  const menu = (p: Page) => p.getByRole('navigation', { name: 'Principal' });

  // El cobrador cobra y avisa a deudores; no emite cuotas ni concilia transferencias.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const collector = await context.newPage();
    await login(collector, COLLECTOR);
    await expect(menu(collector).getByRole('link', { name: 'Socios' })).toBeVisible();
    await expect(menu(collector).getByRole('link', { name: 'Cobranza' })).toBeVisible();
    await expect(menu(collector).getByRole('link', { name: 'Cuotas' })).toHaveCount(0);
    await collector.goto('/cuotas');
    await expect(collector.getByText('No tenés acceso a esta pantalla')).toBeVisible();
    await expect(collector.getByText(/Te falta el permiso «Emitir cuotas»/)).toBeVisible();
    await expectNoHorizontalScroll(collector);
    await collector.screenshot({ path: 'test-results/cobrador-sin-cuotas-390.png', fullPage: true });

    // El tesorero sí ve las cuotas.
    const treasurerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
    try {
      const treasurer = await treasurerContext.newPage();
      await login(treasurer, TREASURER);
      await expect(treasurer).toHaveURL(/\/entrar$/);
      await treasurer.goto('/'); // además es socio: el ingreso le pregunta por dónde entrar
      await expect(menu(treasurer).getByRole('link', { name: 'Cuotas' })).toBeVisible();
    } finally {
      await treasurerContext.close();
    }

    // El dueño le saca «Avisar deudores» al cobrador, con su sesión abierta.
    await login(page, OWNER);
    await expect(page).toHaveURL(/\/$/);
    await page.goto('/club');
    const row = page.getByRole('listitem').filter({ hasText: COLLECTOR });
    await row.getByRole('button', { name: 'Permisos' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox', { name: /Avisar deudores/ })).toBeChecked();
    await dialog.getByRole('checkbox', { name: /Avisar deudores/ }).uncheck();
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: 'test-results/permisos-dueno-390.png' });
    await dialog.getByRole('button', { name: 'Guardar permisos' }).click();
    await expect(page.getByText(/Rigen desde ahora/)).toBeVisible();

    // Sin cerrar sesión, el cobrador pierde Cobranza al cambiar de pantalla.
    await collector.goto('/cuentas');
    await expect(menu(collector).getByRole('link', { name: 'Cobranza' })).toHaveCount(0);
    await collector.goto('/cobranza');
    await expect(collector.getByText(/Te falta el permiso «Avisar deudores»/)).toBeVisible();

    // Se lo devuelve, para dejar la demo como estaba.
    await row.getByRole('button', { name: 'Permisos' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: /Avisar deudores/ }).check();
    await page.getByRole('dialog').getByRole('button', { name: 'Guardar permisos' }).click();
    await expect(page.getByText(/Rigen desde ahora/)).toBeVisible();
  } finally {
    await context.close();
  }
});
