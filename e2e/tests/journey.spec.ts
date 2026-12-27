import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Cuentas de DEMOSTRACIÓN del seed (datos inventados, solo entorno local). La contraseña no
 * está en el repo: sale de `DEMO_PASSWORD` o del `.env` de la raíz (`npm run local:init`).
 */
function setting(name: string): string | undefined {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  const file = join(__dirname, '..', '..', '.env');
  const line = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`)) : undefined;
  return line?.slice(name.length + 1).trim() || undefined;
}
function demoPassword(): string {
  const value = setting('DEMO_PASSWORD');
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
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: 'test-results/socio-inicio-390.png', fullPage: true });

  // Debe cuotas: las ve una por una, con el total.
  await page.getByRole('link', { name: 'Pagar' }).click();
  await expect(page.getByText('Total')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Pagar con Mercado Pago' }).click();
  await expect(page).toHaveURL(/\/pago-simulado/);
  await expect(page.getByRole('heading', { name: 'Pago simulado' })).toBeVisible();
  await expect(page.getByText('no es Mercado Pago y no se cobra nada')).toBeVisible();
  await expectNoHorizontalScroll(page);

  // Volver mantiene la sesión; sus pagos están en su pantalla.
  await page.getByRole('link', { name: 'Volver a mis cuotas' }).click();
  await expect(page.getByRole('heading', { name: /Ibarra/ })).toBeVisible();
  await page.getByRole('link', { name: 'Recibos' }).click();
  await expect(page.getByRole('heading', { name: 'Recibos' })).toBeVisible();
});

test('el dueño invita a un socio, que acepta y ve solo lo suyo', async ({ page, browser }) => {
  const invited = `e2e-${Date.now()}@demo.miclub.test`;
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);

  // Elige un socio del padrón y abre su acceso.
  await page.goto('/cuentas?buscar=Acosta');
  await page.getByRole('link', { name: /Acosta/ }).first().click();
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
    await expect(guest.getByText('Administrar el club')).toHaveCount(0);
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
    await expect(menu(collector).getByRole('link', { name: 'Deudores' })).toBeVisible();
    await menu(collector).getByRole('link', { name: 'El club' }).click();
    await expect(collector.getByRole('link', { name: /Configuración/ })).toBeVisible();
    await expect(collector.getByRole('link', { name: /Cuotas del mes/ })).toHaveCount(0);
    await collector.goto('/deudores');
    await expect(collector.getByRole('checkbox').first()).toBeAttached();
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
      await treasurer.goto('/club'); // además es socio: el ingreso le pregunta por dónde entrar
      await expect(treasurer.getByRole('link', { name: /Cuotas del mes/ })).toBeVisible();
    } finally {
      await treasurerContext.close();
    }

    // El dueño le saca «Avisar deudores» al cobrador, con su sesión abierta.
    await login(page, OWNER);
    await expect(page).toHaveURL(/\/$/);
    await page.goto('/club/configuracion');
    const row = page.getByRole('listitem').filter({ hasText: COLLECTOR });
    await row.getByRole('button', { name: 'Permisos' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox', { name: /Avisar deudores/ })).toBeChecked();
    await dialog.getByRole('checkbox', { name: /Avisar deudores/ }).uncheck();
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: 'test-results/permisos-dueno-390.png' });
    await dialog.getByRole('button', { name: 'Guardar permisos' }).click();
    await expect(page.getByText(/Rigen desde ahora/)).toBeVisible();

    // Sin cerrar sesión, el cobrador deja de poder elegir familias para avisarles. Sigue viendo quién debe.
    await collector.goto('/deudores');
    await expect(collector.getByRole('status').filter({ hasText: /deben? \$/ })).toBeVisible();
    await expect(collector.getByRole('checkbox')).toHaveCount(0);

    // Se lo devuelve, para dejar la demo como estaba.
    await row.getByRole('button', { name: 'Permisos' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: /Avisar deudores/ }).check();
    await page.getByRole('dialog').getByRole('button', { name: 'Guardar permisos' }).click();
    await expect(page.getByText(/Rigen desde ahora/)).toBeVisible();
  } finally {
    await context.close();
  }
});

test('salir espera al servidor: con la red lenta, navegar enseguida no deja la sesión abierta', async ({ page, context }) => {
  await login(page, FAMILY);
  await expect(page).toHaveURL(/\/socio$/);
  await page.route('**/api/auth/sign-out', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => undefined);
  });
  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/\/ingresar/);
  await page.goto('/socio');
  await expect(page).toHaveURL(/\/ingresar/);
  expect((await context.cookies()).filter((c) => c.name.endsWith('session_token'))).toEqual([]);
});

test('si el servidor no puede cerrar la sesión, la pantalla lo dice y la persona sigue adentro', async ({ page }) => {
  await login(page, FAMILY);
  await expect(page).toHaveURL(/\/socio$/);
  await page.route('**/api/auth/sign-out', (route) => route.abort());
  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page.getByRole('alert')).toContainText('No hay conexión');
  await expect(page).toHaveURL(/\/socio$/);
  await page.unroute('**/api/auth/sign-out');
  await page.getByRole('button', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/\/ingresar/);
});

test.describe('club grande', () => {
  test.skip(setting('SEED_LARGE') !== '1', 'necesita el club de 1.800 socios: SEED_LARGE=1');
  const BIG_OWNER = 'dueno.gransur@demo.miclub.test';
  const BIG_FAMILY = 'familia.gransur@demo.miclub.test';

  test('del inicio a los deudores: filtra, elige y avisa de a una familia', async ({ page, context }) => {
    // WhatsApp no se abre de verdad: alcanza con saber a dónde iba.
    const opened: string[] = [];
    await context.route(/wa\.me|whatsapp\.com/, (route) => { opened.push(route.request().url()); return route.fulfill({ body: 'ok' }); });
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: /Para hacer hoy/ })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole('link', { name: /nadie les avisó/ }).click();
    await expect(page).toHaveURL(/\/deudores\?aviso=sin/);

    await page.getByRole('button', { name: /^Filtros/ }).click();
    const filters = page.getByRole('dialog');
    await filters.getByLabel('Disciplina').selectOption({ label: 'Fútbol' });
    await filters.getByLabel('Meses que debe').selectOption('2');
    await filters.getByRole('button', { name: /^Ver \d+ familia/ }).click();
    // Dos filtros seguidos no se pisan.
    await expect(page).toHaveURL(/disciplina=.*meses=2/);
    await expect(page.getByRole('button', { name: 'Quitar filtro Fútbol' })).toBeVisible();

    await page.locator('.check').nth(0).click();
    await page.locator('.check').nth(1).click();
    await expect(page.getByRole('region', { name: 'Familias elegidas' })).toContainText('2 familias');
    await expectNoHorizontalScroll(page);
    await page.getByRole('button', { name: 'Avisar', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Preparar 2 mensajes' }).click();
    await expect(dialog.getByText('1 de 2')).toBeVisible();
    const popup = page.waitForEvent('popup');
    await dialog.getByRole('link', { name: 'Abrir WhatsApp' }).click();
    await (await popup).close();
    await expect(dialog.getByText('2 de 2')).toBeVisible();
    await dialog.getByRole('button', { name: 'Saltear' }).click();
    // Preparar no es avisar: solo cuenta la que se abrió.
    await expect(dialog.getByText('Quedó anotado el aviso a 1 familia.')).toBeVisible();
    expect(opened).toHaveLength(1);
  });

  test('en la ficha registra un pago, lo revierte y anota una promesa', async ({ page }) => {
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: /Para hacer hoy/ })).toBeVisible();
    await page.goto('/deudores?meses=2');
    await page.locator('.person').first().click();
    const total = page.locator('.owes .big');
    await expect(total).toContainText('$');
    const before = await total.textContent();
    await page.getByRole('button', { name: 'Registrar pago' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Registrar \$/ }).click();
    await expect(page.getByText(/Se registró el pago/)).toBeVisible();
    await expect(total).toHaveText('Al día');
    await expectNoHorizontalScroll(page);

    // Revertir vuelve a abrir la deuda; el pago queda en la historia.
    await page.getByRole('button', { name: 'Pago', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revertir' }).click();
    await page.getByRole('dialog').getByLabel('Por qué se revierte').fill('Prueba del recorrido');
    await page.getByRole('dialog').getByRole('button', { name: /^Revertir \$/ }).click();
    await expect(total).toHaveText(before!);
    await expect(page.getByRole('button', { name: 'Pago revertido' }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Anotar promesa' }).click();
    const day = new Date(Date.now() + 5 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    await page.getByRole('dialog').getByLabel('Qué día va a pagar').fill(day);
    await page.getByRole('dialog').getByRole('button', { name: 'Anotar promesa' }).click();
    await expect(page.locator('.owes')).toContainText('Prometió pagar el');
  });

  test('la familia mira la libreta de cada hijo, sus recibos y el carnet', async ({ page }) => {
    await login(page, BIG_FAMILY);
    const people = page.getByTestId('people').getByRole('button');
    await expect(people.first()).toBeVisible();
    expect(await people.count()).toBeGreaterThan(1);
    await people.nth(1).click();
    await expect(people.nth(1)).toHaveAttribute('aria-current', 'true');
    await expectNoHorizontalScroll(page);

    await page.getByRole('link', { name: 'Recibos' }).click();
    await page.getByRole('link', { name: /^Ver/ }).first().click();
    await expect(page).toHaveURL(/\/socio\/recibos\/.+/);
    await expectNoHorizontalScroll(page);

    // El QR lleva un código que no dice nada de la persona.
    const cards = page.waitForResponse((r) => r.url().includes('/me/cards') && r.ok());
    await page.getByRole('link', { name: 'Carnet' }).click();
    const [card] = ((await (await cards).json()) as { cards: { code: string; firstName: string; lastName: string; personId: string }[] }).cards;
    await expect(page.getByRole('img', { name: /Código QR del carnet/ })).toBeVisible();
    for (const known of [card!.firstName, card!.lastName, card!.personId]) expect(card!.code.toLowerCase()).not.toContain(known.toLowerCase());
    await expectNoHorizontalScroll(page);
  });
});
