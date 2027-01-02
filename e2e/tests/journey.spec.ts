import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, test, type Page } from '@playwright/test';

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
/** El medio conectado en el entorno local. */
const PAY = 'Pagar con Pago simulado';
/** «$ 12.345» → 12345. */
const pesosOf = (text: string | null) => Number((text ?? '').replace(/[^\d,-]/g, '').replace(',', '.'));

/** Corre algo adentro del compose local: para simular el paso del tiempo o dejar una cuenta de ejemplo como estaba. */
const compose = (args: string[], input?: string) => execFileSync('docker', ['compose', 'exec', '-T', ...args], { cwd: join(__dirname, '..', '..'), input, stdio: ['pipe', 'pipe', 'inherit'] });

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
test.beforeEach(async ({ page, request }) => {
  // Todas las pruebas salen de la misma IP, y la API admite 600 pedidos por minuto. La más larga usa unos 250: si no
  // alcanzan los que quedan, espera a la ventana siguiente en vez de chocar con el límite.
  const headers = (await request.get('/api/v1/public/support')).headers();
  if (Number(headers['ratelimit-remaining'] ?? 600) < 300) {
    const wait = Number(headers['ratelimit-reset']) * 1000 + 500;
    test.setTimeout(test.info().timeout + wait);
    await page.waitForTimeout(wait);
  }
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

test('el socio ve su deuda y paga: rechazado, reintento y pendiente', async ({ page }) => {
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
  // El botón de pagar se ve sin bajar, también en un celular chico.
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(page.getByRole('link', { name: 'Pagar' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('link', { name: 'Pagar' }).click();
  await expect(page.getByText('Total')).toBeVisible();
  await expect(page.getByRole('region', { name: 'De la cuenta' }).getByRole('checkbox').first()).toBeChecked();
  // El nombre del medio es el del que conectó el club: lo dice la API.
  await expect(page.getByRole('button', { name: PAY })).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
  // Quien prefiere transferir tiene los datos a mano.
  await page.getByText('Pagar de otra forma').click();
  await expect(page.getByText('demo.miclub.cuotas')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copiar el alias' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: PAY }).click();
  await expect(page).toHaveURL(/\/pago-simulado/);
  await expect(page.getByText('no se cobra nada')).toBeVisible();
  await expectNoHorizontalScroll(page);

  // Rechazado: lo dice y ofrece reintentar, con lo que debía otra vez elegido.
  await page.getByRole('button', { name: 'Rechazarlo' }).click();
  await expect(page.getByRole('alert')).toContainText('El pago fue rechazado');
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Reintentar el pago' }).click();
  await page.getByRole('button', { name: PAY }).click();
  await page.getByRole('button', { name: 'Dejarlo pendiente' }).click();
  await expect(page.getByRole('heading', { name: 'Tu pago está pendiente' })).toBeVisible();

  // Una dirección que dice «aprobado» no alcanza: sin el pago en la cuenta, se sigue confirmando.
  await page.goto(page.url().replace('status=pending', 'status=approved'));
  await expect(page.getByRole('heading', { name: 'Estamos confirmando tu pago' })).toBeVisible();
  await expect(page.getByText('Pago acreditado')).toHaveCount(0);
  await page.getByRole('button', { name: 'No llegué a pagar' }).click();
  await expect(page.getByRole('heading', { name: /Ibarra/ })).toBeVisible();
});

test('el socio paga desde la app: se acredita, baja la deuda, tiene su recibo y el club ve por dónde entró', async ({ page, browser }) => {
  // El club agrega un cargo propio de esta corrida: la prueba no gasta las cuotas de la demostración.
  const concept = `Rifa ${Date.now()}`;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const club = await context.newPage();
    await login(club, OWNER);
    await expect(club).not.toHaveURL(/ingresar/);
    await club.goto('/socios');
    await club.getByRole('searchbox').fill('Ibarra');
    await club.getByRole('link', { name: /Ibarra/ }).first().click();
    await club.getByRole('button', { name: 'Agregar cargo' }).click();
    const dialog = club.getByRole('dialog');
    await dialog.getByLabel('Concepto').fill(concept);
    await dialog.getByLabel('Importe').fill('1.234');
    await dialog.getByRole('button', { name: 'Agregar cargo' }).click();
    await expect(club.getByText('Se agregó el cargo')).toBeVisible();

    await login(page, FAMILY);
    const debt = page.getByRole('group', { name: 'Deuda' }).locator('p').first();
    const before = pesosOf(await debt.textContent());
    await page.getByRole('link', { name: 'Pagar' }).click();
    // Paga solo eso.
    const dues = page.locator('.due').filter({ has: page.getByRole('checkbox') });
    await expect(dues.filter({ hasText: concept })).toBeVisible();
    for (const other of await dues.filter({ hasNotText: concept }).all()) await other.getByRole('checkbox').uncheck();
    await expect(page.getByRole('status').filter({ hasText: 'Total' })).toContainText('$\u00a01.234');
    await page.getByRole('button', { name: PAY }).click();
    await page.getByRole('button', { name: 'Aprobar el pago' }).click();

    await expect(page.getByRole('heading', { name: 'Pago acreditado' })).toBeVisible({ timeout: 30_000 });
    const receipt = page.getByRole('article');
    await expect(receipt).toContainText('$\u00a01.234');
    await expect(receipt).toContainText(concept);
    await expect(receipt).toContainText('App, con Pago simulado');
    await expectNoHorizontalScroll(page);
    await page.getByRole('button', { name: 'Ver mis cuotas' }).click();
    await expect.poll(async () => pesosOf(await debt.textContent())).toBe(before - 1234);
    await page.getByRole('link', { name: 'Recibos' }).click();
    await expect(page.getByRole('row').filter({ hasText: concept })).toContainText('App, con Pago simulado');

    // El club ve el mismo pago y por dónde entró. No lo puede revertir a mano: lo hizo el socio.
    await club.reload();
    const payments = club.getByRole('region', { name: /^Pagos/ });
    await expect(payments.getByRole('row').filter({ hasText: 'App, con Pago simulado' }).first()).toContainText('$\u00a01.234');
    await payments.getByRole('button', { name: /^Pago del/ }).first().click();
    await expect(club.getByRole('dialog').getByRole('button', { name: 'Revertir' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('si el club no conectó un medio de cobro, el socio ve cómo pagar', async ({ page }) => {
  await page.route('**/me/payment-options', (route) => route.fulfill({ json: { paymentMethod: null, transfer: null } }));
  await login(page, FAMILY);
  await page.getByRole('link', { name: 'Cómo pagar' }).click();
  await expect(page.getByText(/en efectivo en el club/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pagar con/ })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test('el dueño invita a un socio, que acepta y ve solo lo suyo', async ({ page, browser }) => {
  const invited = `e2e-${Date.now()}@demo.miclub.test`;
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);

  // Elige un socio del padrón y abre su acceso.
  await page.goto('/socios?buscar=Acosta');
  await page.getByRole('link', { name: /Acosta/ }).first().click();
  await expect(page.getByRole('heading', { name: /Acosta/ })).toBeVisible();
  await page.getByRole('button', { name: 'Invitar', exact: true }).click();
  const access = page.getByRole('dialog');
  await access.getByLabel('Email de quien va a ver las cuotas').fill(invited);
  await access.getByRole('button', { name: 'Invitar', exact: true }).click();
  const link = await page.getByLabel('Link de la invitación').inputValue();
  expect(link).toMatch(/\/invitacion#[\w-]{40,}$/);
  await expectNoHorizontalScroll(page);

  // La persona invitada abre el link en un navegador limpio y define su contraseña.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const guest = await context.newPage();
    await guest.goto(link);
    await expect(guest.getByRole('heading', { name: 'Te invitaron a Club Atlético Los Alerces' })).toBeVisible();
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
    await guest.goto('/socios');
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
    await menu(collector).getByRole('link', { name: 'Más' }).click();
    await expect(collector.getByRole('link', { name: /Datos del club/ })).toBeVisible();
    await expect(collector.getByRole('link', { name: /^Cuotas/ })).toHaveCount(0);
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
      await expect(treasurer.getByRole('link', { name: /^Cuotas/ })).toBeVisible();
    } finally {
      await treasurerContext.close();
    }

    // El dueño le saca «Avisar deudores» al cobrador, con su sesión abierta.
    await login(page, OWNER);
    await expect(page).toHaveURL(/\/$/);
    await page.goto('/club/equipo');
    const row = page.getByRole('row').filter({ hasText: COLLECTOR });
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

/** Una persona nueva con un club vacío propio, en un celular. `remove` la saca del equipo que la invitó: la demo queda como estaba. */
async function newClub(page: Page, browser: Browser) {
  const invited = `e2e-club-${Date.now()}@demo.miclub.test`;
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/club/equipo');
  await page.getByRole('button', { name: 'Invitar a alguien' }).click();
  await page.getByLabel('Email').fill(invited);
  await page.getByRole('dialog').getByRole('button', { name: 'Invitar', exact: true }).click();
  const link = await page.getByLabel('Link de la invitación').inputValue();

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  const club = await context.newPage();
  const dialog = club.getByRole('dialog');
  await club.goto(link);
  await club.getByLabel('Elegí tu contraseña').fill('una-clave-propia-2026');
  await club.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();

  // Sin permisos en el club que lo invitó, igual puede crear el suyo.
  await expect(club.getByRole('heading', { name: 'Más' })).toBeVisible();
  await club.goto('/club/configuracion');
  await club.getByRole('button', { name: 'Crear otro club' }).click();
  await dialog.getByLabel('Nombre del club').fill('Club de Prueba');
  await dialog.getByText('Azul', { exact: true }).first().click();
  await dialog.getByRole('button', { name: 'Crear club' }).click();
  await expect(dialog).toHaveCount(0);
  await club.goto('/');
  const remove = async () => {
    await page.reload();
    await page.getByRole('row').filter({ hasText: invited }).getByRole('button', { name: 'Quitar' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Quitar' }).click();
    await expect(page.getByRole('row').filter({ hasText: invited })).toHaveCount(0);
  };
  return { club, dialog, context, remove };
}

test('un club nuevo se arma de cero: precios, disciplina, planilla, inscripción, beca y primera cuota', async ({ page, browser }) => {
  test.setTimeout(120_000); // Es el recorrido más largo: incluye el del director técnico.
  const { club, dialog, context, remove } = await newClub(page, browser);
  try {
    await expect(club.getByRole('heading', { name: /Primeros pasos/ })).toBeVisible();
    await expectNoHorizontalScroll(club);

    // A dónde transferir: un CBU mal copiado no entra. Y el carnet puede pedir estar al día.
    await club.goto('/club/cobro');
    await club.getByRole('button', { name: 'Conectar Pago simulado' }).click();
    await club.getByRole('link', { name: 'Autorizar' }).click();
    await expect(club.getByText('Listo: los socios ya pueden pagar')).toBeVisible();
    await club.getByRole('link', { name: 'Ver el medio de cobro' }).click();
    await expect(club.getByText('Los socios pagan con Pago simulado')).toBeVisible();
    // Desconectar avisa qué se pierde antes de confirmar.
    await club.getByRole('button', { name: 'Desconectar' }).click();
    await expect(dialog).toContainText('en camino no se van a acreditar solos');
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    await expect(club.getByText('Los socios no pueden pagar desde la app')).toBeVisible();
    await expectNoHorizontalScroll(club);
    await club.getByRole('button', { name: 'Cargar', exact: true }).click();
    await club.getByLabel('CBU o CVU').fill('2850590940090418135202');
    await club.getByLabel('Titular').fill('Club de Prueba');
    await club.getByRole('button', { name: 'Guardar datos para transferir' }).click();
    await expect(club.getByRole('alert')).toContainText('no es válido');
    await club.getByLabel('CBU o CVU').fill('28505909 40090418135201');
    await club.getByRole('button', { name: 'Guardar datos para transferir' }).click();
    await expect(club.getByText('2850590940090418135201')).toBeVisible();
    await club.goto('/club/configuracion');
    const rule = club.getByRole('checkbox', { name: /El carnet vale aunque/ });
    await expect(rule).toBeChecked();
    await rule.click();
    await expect(rule).not.toBeChecked();
    await expectNoHorizontalScroll(club);

    await club.goto('/categorias');
    await club.getByRole('button', { name: 'Agregar tipo de socio' }).click();
    await dialog.getByLabel('Nombre').fill('Activo');
    await dialog.getByLabel('Precio por mes').fill('10.000');
    await dialog.getByRole('button', { name: 'Crear tipo de socio' }).click();
    await expect(club.getByText('Tipo de socio creado.')).toBeVisible();

    // Disciplina, liga, temporada, categorías por edad y precio.
    await club.goto('/disciplinas');
    await club.getByRole('button', { name: 'Agregar disciplina' }).click();
    await dialog.getByLabel('Nombre').fill('Vóley');
    await dialog.getByRole('button', { name: 'Crear disciplina' }).click();
    await expect(club.getByRole('heading', { name: 'Vóley' })).toBeVisible();
    await club.getByRole('button', { name: 'Agregar liga' }).last().click();
    await dialog.getByLabel('Nombre').fill('Interna');
    await dialog.getByRole('button', { name: 'Agregar liga' }).click();
    await club.getByRole('button', { name: /^Crear la temporada/ }).click();
    const year = Number(await dialog.getByLabel('Año').inputValue());
    await dialog.getByRole('button', { name: 'Crear temporada' }).click();
    await club.getByRole('button', { name: 'Agregar categoría' }).click();
    await dialog.getByLabel('Nombre').fill('Sub 12');
    await dialog.getByLabel('Nacidos desde').fill(String(year - 12));
    await dialog.getByLabel('Hasta').fill(String(year - 11));
    await dialog.getByRole('button', { name: 'Agregar', exact: true }).click();
    // La siguiente ya propone los dos años anteriores.
    await expect(dialog.getByLabel('Nacidos desde')).toHaveValue(String(year - 14));
    await dialog.getByLabel('Nombre').fill('Sub 14');
    await dialog.getByRole('button', { name: 'Agregar otra' }).click();
    await expect(dialog.getByText('Ya cargaste Sub 12, Sub 14.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cerrar' }).click();
    await club.getByRole('button', { name: 'Confirmar categorías' }).click();
    await expect(club.getByText(`Categorías ${year} confirmadas.`)).toBeVisible();
    await club.getByRole('button', { name: 'Poner precio de Activo' }).click();
    await dialog.getByLabel('Precio por mes').fill('8.000');
    await dialog.getByRole('button', { name: 'Guardar precio' }).click();
    await expect(club.getByText('Precio de Activo guardado.')).toBeVisible();
    await expectNoHorizontalScroll(club);

    // La planilla entra a 390 px, con todo a la vista antes de confirmar.
    await club.goto('/importar');
    await club.locator('input[type=file]').setInputFiles({
      name: 'padron.csv', mimeType: 'text/csv',
      buffer: Buffer.from(`Apellido,Nombre,DNI,Nacimiento,Categoría,Teléfono\nPrueba,Ana,50111222,10/05/${year - 13},Activo,2215550101\nPrueba,Bruno,50111223,02/08/${year - 12},Activo,2215550101\nTotales,,,,,\n`),
    });
    await club.getByRole('button', { name: 'Leer planilla' }).click();
    await expect(club.getByText('Prueba, Ana')).toBeVisible({ timeout: 20_000 });
    await expectNoHorizontalScroll(club);
    await club.getByRole('button', { name: 'Importar 2 socios' }).click();
    await expect(club.getByText(/Se importaron 2 socios/)).toBeVisible();

    // Se anota desde la ficha: la categoría sale sola del año de nacimiento.
    await club.goto('/socios?buscar=Prueba');
    await club.locator('tbody .open').first().click();
    await club.getByRole('button', { name: 'Inscribir', exact: true }).click();
    await dialog.getByRole('button', { name: 'Anotar', exact: true }).click();
    await expect(club.getByRole('list', { name: 'Disciplinas' })).toContainText('Vóley Sub 14');
    await club.goto('/socios?buscar=Bruno');
    await club.locator('tbody .open').first().click();
    await club.getByRole('button', { name: 'Inscribir', exact: true }).click();
    await dialog.getByRole('button', { name: 'Anotar', exact: true }).click();
    await expect(club.getByRole('list', { name: 'Disciplinas' })).toContainText('Vóley Sub 12');
    await club.goto('/socios?buscar=Ana');
    await club.locator('tbody .open').first().click();
    await club.getByRole('button', { name: 'Dar una beca' }).click();
    await dialog.getByLabel('Porcentaje que se descuenta').fill('50');
    await dialog.getByLabel('Sobre qué').selectOption({ label: 'Solo Vóley' });
    await dialog.getByLabel('Motivo').fill('Prueba del recorrido');
    await dialog.getByRole('button', { name: 'Dar la beca' }).click();
    await expect(club.getByText('Beca: 50 % menos en Vóley')).toBeVisible();
    await expectNoHorizontalScroll(club);

    // Un director técnico: el dueño lo invita, le asigna una categoría y ve solo a esos jugadores, sin nada de plata.
    await test.step('el DT ve solo su plantel', async () => {
      // Cómo se juega: con esto arranca cada partido.
      await club.goto('/disciplinas');
      await club.getByRole('link', { name: 'Vóley' }).click();
      await club.getByRole('button', { name: 'Cambiar cómo se juega' }).click();
      await dialog.getByLabel('Duración en minutos').fill('60');
      await dialog.getByLabel('Cuántos titulares').fill('1');
      await dialog.getByRole('button', { name: 'Guardar' }).click();
      await expect(club.getByText('Dura 60 minutos, 1 titular, cambios sin límite, quien sale no vuelve a entrar.')).toBeVisible();

      const coachEmail = `e2e-dt-${Date.now()}@demo.miclub.test`;
      await club.goto('/club/equipo');
      await club.getByRole('button', { name: 'Invitar a alguien' }).click();
      await dialog.getByLabel('Email').fill(coachEmail);
      await dialog.getByRole('button', { name: 'Director técnico' }).click();
      await expect(dialog.getByText(/Hasta entonces no ve a ningún jugador/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Invitar', exact: true }).click();
      const coachLink = await club.getByLabel('Link de la invitación').inputValue();
      const coachContext = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
      try {
        const coach = await coachContext.newPage();
        await coach.goto(coachLink);
        await coach.getByLabel('Elegí tu contraseña').fill('una-clave-propia-2026');
        await coach.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
        await expect(coach.getByRole('heading', { name: 'Todavía no tenés planteles' })).toBeVisible();

        await club.reload();
        await club.getByRole('row').filter({ hasText: coachEmail }).getByRole('button', { name: 'Planteles' }).click();
        await dialog.getByRole('checkbox', { name: 'Sub 14' }).check();
        await dialog.getByRole('checkbox', { name: 'Sub 12' }).check();
        await expectNoHorizontalScroll(club);
        await club.screenshot({ path: 'test-results/planteles-asignar-390.png' });
        await dialog.getByRole('button', { name: 'Guardar planteles' }).click();
        await expect(club.getByText(/Se guardaron los planteles/)).toBeVisible();

        await coach.goto('/');
        await expect(coach).toHaveURL(/\/planteles$/);
        await expect(coach.getByRole('navigation', { name: 'Principal' }).getByRole('link')).toHaveText(['Planteles', 'Más']);
        await expect(coach.locator('tbody .open')).toHaveText(['Sub 12', 'Sub 14']);
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/planteles-390.png', fullPage: true });
        await coach.getByRole('link', { name: 'Sub 14' }).click();
        await expect(coach.getByRole('rowheader', { name: 'Prueba, Ana' })).toBeVisible();
        await expect(coach.getByText('Sin contacto de emergencia')).toBeVisible();
        await expect(coach.locator('main')).not.toContainText(/\$|50111222|deuda/);
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/plantel-390.png', fullPage: true });

        // Un partido: la lista con alguien que sube de la Sub 12, un cambio, el resultado y los minutos calculados.
        const window = coach.getByRole('dialog');
        await coach.getByRole('button', { name: 'Cargar partido' }).click();
        await window.getByRole('textbox', { name: 'Rival' }).fill('Estrella del Sur');
        await window.getByText('Visitante', { exact: true }).click();
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/partido-nuevo-390.png' });
        await window.getByRole('button', { name: 'Crear partido' }).click();
        await expect(coach.getByRole('heading', { name: 'Contra Estrella del Sur' })).toBeVisible();
        await coach.getByRole('button', { name: 'Armar la lista' }).click();
        await window.getByRole('group', { name: 'Prueba, Ana' }).getByText('Titular').click();
        await window.getByText('Sumar de otra categoría').click();
        await window.getByRole('group', { name: 'Prueba, Bruno' }).getByText('Suplente').click();
        await expect(window.getByText('1 titular de 1')).toBeVisible();
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/partido-lista-390.png' });
        await window.getByRole('button', { name: 'Guardar lista' }).click();
        await coach.getByRole('button', { name: 'Agregar cambio' }).click();
        await window.getByLabel('Minuto').fill('40');
        await window.getByLabel('Sale').selectOption({ label: 'Prueba, Ana' });
        await window.getByLabel('Entra').selectOption({ label: 'Prueba, Bruno' });
        await window.getByRole('button', { name: 'Guardar cambio' }).click();
        await expect(coach.getByText('Entró Bruno Prueba por Ana Prueba')).toBeVisible();
        await expect(coach.getByRole('row').filter({ hasText: 'Prueba, Ana' })).toContainText('40 min');
        await expect(coach.getByRole('row').filter({ hasText: 'Prueba, Bruno' })).toContainText('20 min');
        await coach.getByRole('button', { name: 'Corregir minutos de Ana Prueba' }).click();
        await window.getByLabel('Minutos que jugó').fill('38');
        await window.getByRole('button', { name: 'Guardar minutos' }).click();
        await expect(coach.getByRole('row').filter({ hasText: 'Prueba, Ana' })).toContainText('38 min');
        await coach.getByRole('button', { name: 'Cambiar rival, fecha o resultado' }).click();
        await window.getByLabel('Resultado nuestro').fill('3');
        await window.getByLabel('Resultado del rival').fill('1');
        await window.getByRole('button', { name: 'Guardar partido' }).click();
        await expect(coach.getByText(/Ganó 3 a 1/)).toBeVisible();
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/partido-390.png', fullPage: true });
        await coach.getByRole('link', { name: 'Volver a Sub 14' }).click();
        await expect(coach.getByRole('row').filter({ hasText: 'Prueba, Ana' })).toContainText('1 partido, 38 min');
        await expectNoHorizontalScroll(coach);
        await coach.screenshot({ path: 'test-results/plantel-390.png', fullPage: true });
        await coach.setViewportSize({ width: 1280, height: 800 });
        await coach.screenshot({ path: 'test-results/plantel-1280.png', fullPage: true });
        await coach.getByRole('link', { name: 'Prueba, Ana' }).click();
        await expect(coach.getByText(/1 partido jugado, 38 minutos/)).toBeVisible();
        await coach.screenshot({ path: 'test-results/jugador-1280.png', fullPage: true });
        // Las mediciones llevan un permiso propio: el DT no las ve y el dueño sí.
        await expect(coach.getByRole('heading', { name: 'Mediciones' })).toHaveCount(0);
        await expect(coach.getByRole('heading', { name: 'Antropometría' })).toHaveCount(0);
        await club.goto('/planteles');
        await club.getByRole('link', { name: 'Sub 14' }).click();
        await club.getByRole('link', { name: 'Cargar mediciones' }).click();
        const ana = club.getByRole('group', { name: 'Prueba, Ana' });
        await ana.getByLabel('Estatura (cm)').fill('1525');
        await club.getByRole('button', { name: 'Guardar mediciones' }).click();
        await expect(club.getByRole('alert')).toContainText('Revisá los números de Ana Prueba');
        await ana.getByLabel('Estatura (cm)').fill('152,5');
        await ana.getByLabel('Peso (kg)').fill('43');
        await expectNoHorizontalScroll(club);
        await club.getByRole('button', { name: 'Guardar mediciones' }).click();
        await expect(club.getByText('Se guardó 1 medición.')).toBeVisible();
        await expect(club.getByText(/Última: 152,5 cm, 43 kg/)).toBeVisible();
        await club.screenshot({ path: 'test-results/mediciones-390.png', fullPage: true });
        await club.getByRole('link', { name: 'Volver a Sub 14' }).click();
        await club.getByRole('link', { name: 'Prueba, Ana' }).click();
        await expect(club.getByRole('row').filter({ hasText: '152,5 cm, 43 kg' })).toBeVisible();
        await expectNoHorizontalScroll(club);
        // La antropometría, aparte: un pliegue en milímetros y un perímetro en centímetros.
        await club.getByRole('link', { name: 'Cargar una toma' }).click();
        await club.getByRole('group', { name: 'Pliegues (mm)' }).getByLabel('Tríceps').fill('9,5');
        await club.getByRole('group', { name: 'Perímetros (cm)' }).getByLabel('Cintura').fill('623');
        await club.getByRole('button', { name: 'Guardar toma' }).click();
        await expect(club.getByRole('alert')).toContainText('Revisá cintura');
        await club.getByRole('group', { name: 'Perímetros (cm)' }).getByLabel('Cintura').fill('62,3');
        await expectNoHorizontalScroll(club);
        await club.screenshot({ path: 'test-results/antropometria-390.png', fullPage: true });
        await club.getByRole('button', { name: 'Guardar toma' }).click();
        const taken = club.getByRole('region', { name: 'Medidas de cada toma' });
        await expect(taken.getByRole('row').filter({ hasText: 'Tríceps' })).toContainText('9,5');
        await expect(taken.getByRole('row').filter({ hasText: 'Cintura' })).toContainText('62,3');
        await expectNoHorizontalScroll(club);
        await club.screenshot({ path: 'test-results/jugador-390.png', fullPage: true });
        await coach.goto('/socios');
        await expect(coach.getByText(/Te falta el permiso/)).toBeVisible();
      } finally {
        await coachContext.close();
      }
    });

    // La cuota: dos sociales, un vóley entero y otro a mitad de precio.
    await club.goto('/cuotas');
    await club.getByRole('button', { name: /^Preparar / }).click();
    await dialog.getByRole('button', { name: /^Emitir 4 cuotas por \$\s32\.000$/ }).click();
    await expect(club.getByText(/Se emitieron 4 cuotas/)).toBeVisible();

    // Con un cobro abierto, desconectar dice cuántos hay y pide confirmar. Vale también si se abrió con la pantalla ya cargada.
    await club.goto('/club/cobro');
    await club.getByRole('button', { name: 'Conectar Pago simulado' }).click();
    await club.getByRole('link', { name: 'Autorizar' }).click();
    await expect(club.getByText('Listo: los socios ya pueden pagar')).toBeVisible();
    await club.goto('/socios?buscar=Prueba');
    await club.locator('tbody .open').first().click();
    await club.getByRole('button', { name: 'Avisar', exact: true }).click();
    const payLink = /\/pagar\/[\w.-]+/.exec((await dialog.locator('.quote').textContent())!)![0];
    await club.goto('/club/cobro');
    await expect(club.getByText('Los socios pagan con Pago simulado')).toBeVisible();
    const payer = await context.newPage();
    await payer.goto(payLink);
    await payer.getByRole('button', { name: PAY }).click();
    await expect(payer.getByRole('button', { name: 'Aprobar el pago' })).toBeVisible();

    await club.getByRole('button', { name: 'Desconectar' }).click();
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    await expect(dialog).toContainText('Hay un cobro abierto');
    await expectNoHorizontalScroll(club);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(club.getByText('Los socios pagan con Pago simulado')).toBeVisible();
    // Ahora la pantalla ya sabe que hay uno: lo dice de entrada y pregunta una sola vez.
    await club.getByRole('button', { name: 'Desconectar' }).click();
    await expect(dialog).toContainText('Hay 1 cobro abierto');
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    await expect(club.getByText('Los socios no pueden pagar desde la app')).toBeVisible();

    // La actividad se lee sin saber de sistemas.
    await club.goto('/club/actividad');
    await expect(club.getByText('Dio una beca')).toBeVisible();
    await club.getByRole('button', { name: 'Ver más' }).click(); // Lo primero que hizo ya no entra en el primer tramo.
    await expect(club.getByText('Agregó una disciplina: Vóley')).toBeVisible();
    await expect(club.getByText('Cambió los datos para transferir al club')).toBeVisible();
    await expect(club.locator('body')).not.toContainText(/set-price|category_equivalence|confirm-equivalences/);
    await expectNoHorizontalScroll(club);
  } finally {
    await context.close();
  }

  await remove();
});

test('importar con DNI faltante y adelantar cuotas: el link de pago, la caja, lo que sobra y el precio congelado', async ({ page, browser }) => {
  test.slow();
  const { club, dialog, context, remove } = await newClub(page, browser);
  try {
    await club.goto('/club/cobro');
    await club.getByRole('button', { name: 'Conectar Pago simulado' }).click();
    await club.getByRole('link', { name: 'Autorizar' }).click();
    await expect(club.getByText('Listo: los socios ya pueden pagar')).toBeVisible();
    await club.goto('/categorias');
    await club.getByRole('button', { name: 'Agregar tipo de socio' }).click();
    await dialog.getByLabel('Nombre').fill('Activo');
    await dialog.getByLabel('Precio por mes').fill('10.000');
    await dialog.getByRole('button', { name: 'Crear tipo de socio' }).click();
    await expect(club.getByText('Tipo de socio creado.')).toBeVisible();

    await test.step('la fila sin DNI se corrige antes de confirmar', async () => {
      await club.goto('/importar');
      await club.locator('input[type=file]').setInputFiles({
        name: 'padron.csv', mimeType: 'text/csv',
        buffer: Buffer.from('Apellido,Nombre,DNI,Categoría,Teléfono\nPrueba,Ana,50111222,Activo,2215550101\nPrueba,Bruno,,Activo,2215550101\nDuda,Carla,12,Activo,2215550102\nDuda,Darío,,Activo,2215550102\n'),
      });
      await club.getByRole('button', { name: 'Leer planilla' }).click();
      await expect(club.getByRole('heading', { name: 'Quedan afuera por el DNI: 3' })).toBeVisible({ timeout: 20_000 });
      await expect(club.getByRole('row').filter({ hasText: 'Duda, Carla' })).toContainText('El DNI no es válido. En la planilla dice 12');
      await expectNoHorizontalScroll(club);

      // Otra persona tiene la misma importación abierta y corrige primero.
      const other = await context.newPage();
      await other.goto(club.url());
      await other.getByLabel('DNI de Bruno Prueba').fill('50.111.223');
      await other.getByRole('button', { name: 'Guardar el DNI de Bruno Prueba' }).click();
      await expect(other.getByText('Bruno Prueba ya entra.')).toBeVisible();
      await other.close();
      await club.getByLabel('DNI de Carla Duda').fill('50111224');
      await club.getByRole('button', { name: 'Guardar el DNI de Carla Duda' }).click();
      await expect(club.getByText('Otra persona cambió esta importación. Revisá la fila y corregila de nuevo. Habías escrito 50111224 para Carla Duda (fila 4).')).toBeVisible();
      await expect(club.getByRole('heading', { name: 'Quedan afuera por el DNI: 2' })).toBeVisible();
      await expect(club.getByLabel('DNI de Carla Duda')).toHaveValue('50111224');
      await club.getByRole('button', { name: 'Guardar el DNI de Carla Duda' }).click();
      await expect(club.getByText('Carla Duda ya entra.')).toBeVisible();
      await expect(club.getByText('1 queda afuera por el DNI')).toBeVisible();
      // Cada fila es un socio. Compartir la cuenta es opcional, y hay que marcarlo.
      await club.getByText('Compartir cuenta (opcional)').click();
      await expect(club.getByRole('checkbox', { name: /^Juntar a/ })).not.toBeChecked();
      await club.locator('label', { hasText: 'Juntar a Ana, Bruno' }).click();
      await expect(club.getByText(/3 socios, 1 cuenta compartida/)).toBeVisible();
      await club.getByRole('button', { name: 'Importar 3 socios' }).click();
      await expect(club.getByText(/Se importaron 3 socios/)).toBeVisible();
      await expect(club.getByRole('heading', { name: 'Quedaron afuera por el DNI: 1' })).toBeVisible();
      await expectNoHorizontalScroll(club);
    });

    const ficha = async (name: string) => {
      await club.goto(`/socios?buscar=${name}`);
      await club.locator('tbody .open').first().click();
    };
    const charge = async (concept: string, amount: string) => {
      await club.getByRole('button', { name: 'Agregar cargo' }).click();
      await dialog.getByLabel('Concepto').fill(concept);
      await dialog.getByLabel('Importe').fill(amount);
      await dialog.getByRole('button', { name: 'Agregar cargo' }).click();
      await expect(club.getByText(/Se agregó el cargo/)).toBeVisible();
    };
    const month = club.getByRole('group', { name: 'Meses para adelantar' }).getByRole('checkbox');

    await test.step('desde el link: adelantar suma toda la deuda', async () => {
      await ficha('Prueba');
      await charge('Camiseta', '1.000');
      await club.getByRole('button', { name: 'Avisar', exact: true }).click();
      const payLink = /\/pagar\/[\w.-]+/.exec((await dialog.locator('.quote').textContent())!)![0];
      const payer = await context.newPage();
      await payer.goto(payLink);
      const payerMonth = payer.getByRole('group', { name: 'Meses para adelantar' }).getByRole('checkbox');
      // Quien solo quiere pagar no se cruza con los meses.
      await expect(payerMonth.first()).toBeHidden();
      await payer.getByText('Adelantar cuotas', { exact: true }).click();
      await expect(payer.getByText('Si la cuota sube, no pagás la diferencia.')).toBeVisible();
      await payer.getByRole('checkbox', { name: /Camiseta/ }).uncheck({ force: true });
      await payerMonth.first().check({ force: true });
      await expect(payer.getByRole('checkbox', { name: /Camiseta/ })).toBeChecked();
      await expect(payer.locator('.pay-foot')).toContainText('21.000');
      await expectNoHorizontalScroll(payer);
      await payer.getByRole('button', { name: PAY }).click();
      await payer.getByRole('button', { name: 'Aprobar el pago' }).click();
      await expect(payer.getByRole('heading', { name: 'Cuotas adelantadas' })).toBeVisible({ timeout: 20_000 });
      await payer.goto(payLink);
      await expect(payer.getByText('No tenés nada pendiente')).toBeVisible();
      await expect(payer.getByRole('region', { name: 'Cuotas adelantadas' })).toContainText('20.000');
      await payer.close();
    });

    await test.step('en el club: una transferencia de más adelanta un mes y el resto queda para revisar', async () => {
      await ficha('Duda');
      await charge('Matrícula', '10.000');
      await club.getByRole('button', { name: 'Cobrar', exact: true }).click();
      await dialog.getByText('Transferencia', { exact: true }).click();
      await dialog.getByLabel('Importe que recibiste').fill('12.500');
      await month.first().check({ force: true });
      // Lo que entró no se cambia solo: si no alcanza, no se puede registrar.
      await expect(dialog.getByLabel('Importe que recibiste')).toHaveValue('12.500');
      await expect(dialog.getByText(/Para adelantar esa cuota faltan \$\s7\.500/)).toBeVisible();
      await expect(dialog.getByRole('button', { name: /^Registrar \$/ })).toBeDisabled();
      await expectNoHorizontalScroll(club);
      await dialog.getByRole('button', { name: /^poné \$\s20\.000/ }).click();
      await expect(dialog.getByLabel('Importe que recibiste')).toHaveValue('20.000');
      await dialog.getByLabel('Importe que recibiste').fill('22.500');
      await dialog.getByRole('button', { name: /^Registrar \$/ }).click();
      await expect(dialog.getByRole('alert')).toContainText(/Sobran \$\s2\.500/);
      await dialog.getByText(/^Dejar \$\s2\.500 para revisar/).click();
      await expectNoHorizontalScroll(club);
      await dialog.getByRole('button', { name: /^Registrar \$/ }).click();
      await expect(club.getByText(/Se registró el pago/)).toBeVisible();
      await expect(club.getByRole('table', { name: 'Cuotas adelantadas' })).toContainText('Si sube, no paga la diferencia');
      await club.goto('/pagos/revisar');
      await expect(club.getByRole('row').filter({ hasText: 'Duda' })).toContainText(/Sobran \$\s2\.500/);
      await expectNoHorizontalScroll(club);
      await club.getByRole('button', { name: 'Revisar el pago de Duda, Carla' }).click();
      await dialog.getByLabel('Qué decidiste').fill('Queda para la próxima cuota');
      await dialog.getByRole('button', { name: 'Marcar como revisado' }).click();
      await expect(club.getByText('No hay pagos para revisar')).toBeVisible();
    });

    const guest = await context.browser()!.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
    const socio = await guest.newPage();
    const receipt = socio.locator('.receipt');
    await test.step('el recibo del socio cuenta lo que adelantó', async () => {
      await ficha('Prueba');
      await club.getByRole('button', { name: 'Invitar', exact: true }).click();
      await dialog.getByLabel('Email de quien va a ver las cuotas').fill(`e2e-${Date.now()}@demo.miclub.test`);
      await dialog.getByRole('button', { name: 'Invitar', exact: true }).click();
      await socio.goto(await dialog.getByLabel('Link de la invitación').inputValue());
      await socio.getByLabel('Elegí tu contraseña').fill('una-clave-propia-2026');
      await socio.getByRole('button', { name: 'Crear mi cuenta y aceptar' }).click();
      await expect(socio).toHaveURL(/\/socio$/);
      await socio.goto('/socio/recibos');
      await socio.locator('.open').first().click();
      await expect(receipt).toContainText('Si la cuota sube, no se cobra la diferencia');
      await expect(receipt).toContainText('20.000');
      await expectNoHorizontalScroll(socio);
    });

    await test.step('quien quedó sin DNI de antes se completa desde Socios', async () => {
      // Una ficha vieja, de cuando el DNI no era obligatorio.
      compose(['db', 'psql', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1'], "UPDATE people SET dni = NULL WHERE last_name = 'Duda' AND first_name = 'Carla';");
      await club.goto('/socios');
      await club.getByRole('link', { name: 'Revisar el DNI de 1 socio' }).click();
      await expect(club.getByRole('heading', { name: 'Sin DNI: 1' })).toBeVisible();
      await expectNoHorizontalScroll(club);
      await club.getByRole('button', { name: 'Cargar DNI de Carla Duda' }).click();
      await dialog.getByLabel('DNI').fill('50111222');
      await dialog.getByRole('button', { name: 'Guardar DNI' }).click();
      await expect(dialog.getByRole('alert')).toContainText('Ya hay un socio con ese DNI');
      await dialog.getByLabel('DNI').fill('50111224');
      await dialog.getByRole('button', { name: 'Guardar DNI' }).click();
      await expect(club.getByText('Todos los socios tienen su DNI')).toBeVisible();
    });

    await test.step('la cuota sube, y quien adelantó no paga la diferencia', async () => {
      await club.goto('/club/reglas');
      await expect(club.getByRole('checkbox', { name: 'Quien adelanta conserva el precio' })).toBeChecked();
      await expect(club.getByText(/Hoy hay 2 cuotas adelantadas: 2 conservan el precio/)).toBeVisible();
      await club.goto('/categorias');
      await club.getByRole('button', { name: 'Cambiar precio de Activo' }).click();
      await dialog.getByLabel('Precio por mes').fill('12.000');
      await dialog.getByRole('button', { name: 'Guardar precio' }).click();
      await club.goto('/cuotas');
      await club.getByRole('button', { name: /^Preparar / }).click();
      await dialog.getByRole('button', { name: /^Emitir / }).click();
      await expect(club.getByText(/Se emitieron 2 cuotas/)).toBeVisible();
      await ficha('Prueba');
      await expect(club.getByRole('group', { name: 'Deuda' })).toContainText('Al día');
      await club.getByRole('button', { name: /^Pago del/ }).first().click();
      await dialog.getByRole('link', { name: 'Ver recibo' }).click();
      await expect(club.getByRole('heading', { name: 'Bonificado por pagar antes' })).toBeVisible();
      await expectNoHorizontalScroll(club);
      await socio.reload();
      await expect(receipt).toContainText('Ya se usó para pagar esa cuota');
      await expect(receipt.getByRole('heading', { name: 'Bonificado por pagar antes' })).toBeVisible();
      await expect(receipt).toContainText('4.000');
      await expectNoHorizontalScroll(socio);
      await guest.close();
    });
  } finally {
    await context.close();
  }
  await remove();
});

test('si algo de adelantos o DNI no se puede consultar, lo dice en vez de mostrar cero, y la deuda se paga igual', async ({ page, browser }) => {
  const down = { status: 500, contentType: 'application/json', body: '{"error":"Falló"}' };
  for (const path of ['**/payments/review', '**/people/missing-dni', '**/people/dni-conflicts']) await page.route(path, (route) => route.fulfill(down));
  await login(page, OWNER);
  for (const text of ['Pagos para revisar', 'Socios sin DNI', 'DNI repetidos']) await expect(page.getByRole('link', { name: `${text}: no se pudo calcular` })).toBeVisible();

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const family = await context.newPage();
    await family.route('**/advance-options', (route) => route.fulfill(down));
    await login(family, FAMILY);
    await expect(family).toHaveURL(/\/socio$/);
    await family.goto('/socio/pagar');
    await expect(family.getByText('No pudimos ver qué cuotas se pueden adelantar.')).toBeVisible();
    await expect(family.getByRole('button', { name: PAY })).toBeEnabled();
    await family.unroute('**/advance-options');
    await family.getByRole('button', { name: 'Reintentar' }).click();
    await expect(family.getByText('No pudimos ver qué cuotas se pueden adelantar.')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('la ayuda: cada persona ve las guías de lo que puede hacer, y el socio cómo pagarle a su club', async ({ page, browser }) => {
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/club');
  await page.getByRole('link', { name: /^Ayuda/ }).click();
  await expect(page.locator('.places a')).toHaveCount(7);
  await page.getByRole('link', { name: /^Avisar/ }).click();
  await expect(page.getByRole('heading', { name: 'Avisar', level: 1 })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('link', { name: 'Ir a Deudores' }).click();
  await expect(page).toHaveURL(/\/deudores/);

  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'es-AR' });
  try {
    const member = await context.newPage();
    await login(member, FAMILY);
    await member.getByRole('link', { name: 'Ayuda' }).click();
    await expect(member.getByRole('heading', { name: 'Cómo pagar' })).toBeVisible();
    await expect(member.getByText(PAY)).toBeVisible();
    await expect(member.getByText('demo.miclub.cuotas')).toBeVisible();
    await expectNoHorizontalScroll(member);
  } finally {
    await context.close();
  }
});

test('si el medio de cobro perdió la conexión, el dueño lo ve en Inicio y en Medio de cobro', async ({ page }) => {
  await page.route(/\/api\/v1\/payment-methods$/, async (route) => {
    const response = await route.fetch();
    const { methods } = await response.json() as { methods: object[] };
    await route.fulfill({ response, json: { methods: methods.map((m) => ({ ...m, status: 'REVOKED', ready: false, reconnectRequired: true, pendingNotices: 3 })) } });
  });
  const lost = 'Pago simulado perdió la conexión. Volvé a conectarlo. Hay 3 avisos de pago en espera.';
  await login(page, OWNER);
  await page.getByRole('link', { name: lost }).click();
  await expect(page).toHaveURL(/\/club\/cobro$/);
  await expect(page.getByRole('alert')).toContainText(lost);
  await expect(page.getByRole('button', { name: 'Conectar Pago simulado' })).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test('los avisos de pago sin procesar: el dueño registra una devolución, cierra uno y después los de una cuenta', async ({ page }) => {
  // Un pago cargado que el proveedor informó dos veces, y cuatro avisos de una cuenta que el club ya no usa.
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1'], `
    WITH club AS (SELECT id FROM organizations WHERE name = 'Club Atlético Los Alerces'),
    family AS (SELECT a.organization_id, a.id FROM accounts a JOIN club ON club.id = a.organization_id ORDER BY a.name LIMIT 1),
    intent AS (
      INSERT INTO payment_intents (organization_id, account_id, charge_ids, amount_cents, provider, expires_at)
      SELECT organization_id, id, '{}', 123400, 'simulated', now() FROM family RETURNING organization_id, account_id, id
    ),
    both_payments AS (
      INSERT INTO payments (organization_id, account_id, intent_id, amount_cents, method, provider, paid_at, external_reference)
      SELECT organization_id, account_id, id, 123400, 'ONLINE', 'simulated', now(), reference
      FROM intent, (VALUES ('sim:00000000-0000-4000-8000-0000000000a1'), ('sim:00000000-0000-4000-8000-0000000000a2')) AS r(reference) RETURNING organization_id
    ),
    provider_side AS (
      INSERT INTO simulated_payments (id, organization_id, intent_id, status, amount_cents)
      SELECT '00000000-0000-4000-8000-0000000000a1'::uuid, organization_id, id, 'APPROVED', 123400 FROM intent
    ),
    paid AS (SELECT DISTINCT organization_id FROM both_payments)
    INSERT INTO webhook_events (organization_id, provider, event_key, topic, resource_id, provider_user_id, outcome, payment_status)
    SELECT organization_id, 'simulated', 'e2e:' || resource, 'payment', resource, account, outcome, status FROM paid, (VALUES
      ('00000000-0000-4000-8000-0000000000a2', 'cuenta-vieja', 'duplicate', 'APPROVED'), ('1001', 'cuenta-vieja', NULL, NULL),
      ('1002', 'cuenta-vieja', 'not-found', NULL), ('1003', 'cuenta-vieja', 'not-found', NULL), ('1004', 'cuenta-vieja', 'not-found', NULL)) AS e(resource, account, outcome, status);`);
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, OWNER);
  await page.getByRole('link', { name: 'Hay 5 avisos de pago de Pago simulado para revisar.' }).click();
  const section = page.getByRole('region', { name: 'Avisos sin procesar' });
  await expect(section).toContainText('No se sabe si fue un pago o una devolución');
  await expectNoHorizontalScroll(page);

  const dialog = page.getByRole('dialog');
  // Cerrar uno que coincide con el pago de un socio avisa y pide confirmar.
  const repeated = section.getByRole('row').filter({ hasText: '00000000-0000-4000-8000-0000000000a2' });
  await repeated.getByRole('button', { name: 'Cerrar aviso' }).click();
  await dialog.getByLabel('Por qué lo cerrás').fill('Lo dejo para después');
  await dialog.getByRole('button', { name: 'Cerrar aviso' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Un aviso coincide con el cobro de un socio');
  await expect(dialog.getByRole('button', { name: 'Cerrar igual' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(repeated).toHaveCount(1);

  await repeated.getByRole('button', { name: 'Registrar devolución' }).click();
  await expect(dialog).toContainText('MiClub no mueve la plata');
  await expect(dialog).toContainText('El pago a devolver es el número 00000000-0000-4000-8000-0000000000a2');
  await dialog.getByLabel('Por qué se devuelve').fill('Pagó dos veces');
  await dialog.getByRole('button', { name: /^Registrar devolución de \$\s1\.234$/ }).click();
  await expect(section).toContainText(/Se registró la devolución de \$\s1\.234/);
  await expect(section.getByRole('row').filter({ hasText: '00000000-0000-4000-8000-0000000000a2' })).toHaveCount(0);

  await section.getByRole('row').filter({ hasText: '1002' }).getByRole('button', { name: 'Cerrar aviso' }).click();
  await dialog.getByLabel('Por qué lo cerrás').fill('Era una prueba');
  await dialog.getByRole('button', { name: 'Cerrar aviso' }).click();
  await expect(section).toContainText('Se cerró el aviso.');
  await expect(section).toContainText('1003');

  // Con la pantalla abierta, 1004 se resuelve solo: al controlar los pagos se va, y su diálogo ya no deja actuar.
  await expect(section.getByRole('row').filter({ hasText: '1004' })).toHaveCount(1);
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1'], "UPDATE webhook_events SET processed_at = now(), outcome = 'processed' WHERE event_key = 'e2e:1004';");
  await expect(section.getByRole('row').filter({ hasText: '1004' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Controlar pagos ahora' }).click();
  await section.getByRole('row').filter({ hasText: '1004' }).getByRole('button', { name: 'Cerrar aviso' }).click();
  await expect(dialog).toContainText('Este aviso ya se resolvió');
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(section.getByRole('row').filter({ hasText: '1004' })).toHaveCount(0);
  await expect(section).toContainText('1003');
  await expect(page.getByText('Listo: se compararon los pagos de los últimos tres días.')).toBeVisible({ timeout: 30_000 });

  // Cerrar los de la cuenta incluye los que no existen, y lo dice antes.
  await section.getByRole('button', { name: 'Cerrar todos los de esta cuenta' }).click();
  await expect(dialog).toContainText('Se cierran todos los avisos de Pago simulado, cuenta cuenta-vieja: de una cuenta sin conexión (1), no aparecen (1)');
  await dialog.getByLabel('Por qué los cerrás').fill('Ya no usamos esa cuenta');
  await dialog.getByRole('button', { name: 'Cerrar 2 avisos' }).click();
  await expect(section).toContainText('No queda ninguno.');

  // Una cuenta anterior. Se carga recién ahora: el control quita las que no se pueden consultar.
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1'], `INSERT INTO payment_retired_accounts (organization_id, provider, provider_user_id, access_token_enc, keep_until)
    SELECT id, 'simulated', 'cuenta-anterior', 'sin-uso', now() + interval '3 days' FROM organizations WHERE name = 'Club Atlético Los Alerces';`);
  await page.reload();
  const previous = page.getByRole('listitem').filter({ hasText: 'cuenta-anterior' });
  await expect(previous).toContainText('Sin cobros abiertos');
  await previous.getByRole('button', { name: /^Quitar/ }).click();
  await expect(previous).toHaveCount(0);
  await page.goto('/club/actividad');
  await expect(page.getByText('Quitó una cuenta de cobro anterior')).toBeVisible();
  await expect(page.getByText('Registró la devolución de un pago hecho por la app')).toBeVisible();
  await expect(page.getByText('Cerró avisos de pago').first()).toBeVisible();
});

test('un cobro vencido no se puede aprobar: ofrece empezar el pago de nuevo', async ({ page }) => {
  await login(page, FAMILY);
  await page.getByRole('link', { name: 'Pagar' }).click();
  await page.getByRole('button', { name: PAY }).click();
  await expect(page.getByRole('button', { name: 'Aprobar el pago' })).toBeVisible();
  // Vence con la pantalla abierta: la API lo rechaza y, al volver a mirar, ya figura vencido.
  await page.route('**/public/simulated-checkouts/*', async (route) => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 409, json: { error: 'El link de pago venció. Empezá de nuevo' } });
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...await response.json() as object, status: 'PENDING', expired: true } });
  });
  await page.getByRole('button', { name: 'Aprobar el pago' }).click();
  await expect(page.getByText('Este link de pago venció')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar el pago' })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.getByRole('link', { name: 'Empezar el pago de nuevo' }).click();
  await expect(page.getByRole('link', { name: 'Pagar' })).toBeVisible();
});

test('el QR del carnet: sin sesión pide ingresar y vuelve; el equipo ve si está al día y un socio no ve nada', async ({ page, browser }) => {
  await login(page, FAMILY);
  await expect(page).toHaveURL(/\/socio$/);
  const cards = page.waitForResponse((r) => r.url().includes('/me/cards') && r.ok());
  await page.goto('/socio/carnet');
  const [card] = ((await (await cards).json()) as { cards: { code: string; firstName: string; lastName: string }[] }).cards;
  const url = `/c/${card!.code.replaceAll('-', '')}`;

  // Un socio, aunque el carnet sea suyo, recibe lo mismo que con un código inventado.
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'No encontramos este carnet' })).toBeVisible();
  const own = await page.locator('main').innerText();
  await page.goto(`/c/${'0'.repeat(32)}`);
  await expect(page.getByRole('heading', { name: 'No encontramos este carnet' })).toBeVisible();
  expect(await page.locator('main').innerText()).toBe(own);
  expect(own).not.toContain(card!.lastName);

  // El cobrador lo abre con la cámara, sin haber ingresado.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-AR' });
  try {
    const staff = await context.newPage();
    await staff.goto(url);
    await expect(staff).toHaveURL(/\/ingresar\?volver=/);
    await staff.getByLabel('Email').fill('cobrador.alerces@demo.miclub.test');
    await staff.getByLabel('Contraseña').fill(PASSWORD);
    await staff.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(staff).toHaveURL(new RegExp(`${url}$`));
    await expect(staff.getByRole('heading', { level: 1 })).toContainText(card!.firstName);
    await expect(staff.getByRole('status')).toContainText(/^(Al día|No está al día)/);
    await expect(staff.locator('main')).not.toContainText(/\$|DNI/);
    await expectNoHorizontalScroll(staff);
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

  test('del inicio a los deudores: filtra, elige y avisa de a uno', async ({ page, context }) => {
    // WhatsApp no se abre de verdad: alcanza con saber a dónde iba.
    const opened: string[] = [];
    await context.route(/wa\.me|whatsapp\.com/, (route) => { opened.push(route.request().url()); return route.fulfill({ body: 'ok' }); });
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    await expectNoHorizontalScroll(page);
    // Dos números distintos: lo cobrado de la cuota del mes y la plata que entró en el mes.
    await expect(page.locator('.kpi')).toContainText(/Cuota de \w+ cobrada/);
    await expect(page.locator('.kpi')).toContainText(/Plata que entró en \w+/);
    await page.getByRole('link', { name: /nadie les avisó/ }).click();
    await expect(page).toHaveURL(/\/deudores\?aviso=sin/);

    // Los mismos filtros que Socios, siempre a la vista.
    await page.getByRole('combobox', { name: 'Disciplina' }).selectOption({ label: 'Fútbol' });
    await expect(page.locator('table:not(.stale) tbody tr').first()).toContainText('Fútbol');
    await expect(page.locator('main')).not.toContainText(/famili/i);
    await page.getByRole('button', { name: /^Filtros/ }).click();
    const filters = page.getByRole('dialog');
    await filters.getByLabel('Orden').selectOption({ label: 'Apellido' });
    await filters.getByRole('button', { name: /^Ver [\d.]+ socio/ }).click();
    // Dos filtros seguidos no se pisan.
    await expect(page).toHaveURL(/disciplina=.*orden=nombre/);
    await expect(page.getByRole('button', { name: 'Quitar filtro Sin avisar' })).toBeVisible();
    // La pestaña dice cuántos socios trae: la lista tiene esa cantidad.
    const tab = page.getByRole('group', { name: 'Meses que debe' }).getByRole('button', { name: /^2 meses/ });
    const count = /meses\s*([\d.]+),/.exec((await tab.textContent())!)![1]!;
    await tab.click();
    await expect(page).toHaveURL(/meses=2/);
    await expect(page.getByRole('status').filter({ hasText: /deben? \$/ })).toContainText(new RegExp(`^${count} socios? `));

    await page.locator('tbody .check').nth(0).click();
    await page.locator('tbody .check').nth(1).click();

    // Abrir una ficha y volver conserva filtros, pestaña, lo elegido y la posición.
    const third = page.locator('tbody .open').nth(9);
    await third.scrollIntoViewIfNeeded();
    const [name, top] = [await third.textContent(), await page.evaluate(() => window.scrollY)];
    await third.click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(name!.split(',')[0]!);
    await page.getByRole('link', { name: 'Volver a Deudores' }).click();
    await expect(page).toHaveURL(/disciplina=.*meses=2/);
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(top);
    await expect(third).toBeInViewport();
    await expect(page.getByRole('region', { name: 'Elegidos para avisar' })).toContainText('2 elegidos');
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
    await expect(dialog.getByText('Quedó anotado 1 aviso.')).toBeVisible();
    expect(opened).toHaveLength(1);
  });

  test('el inicio suma lo mismo que Deudores y lleva a la ficha, y la actividad llega de a tramos', async ({ page }) => {
    await login(page, BIG_OWNER);
    const list = page.getByRole('region', { name: 'Por disciplina' });
    await expect(list.getByText('Cuota social')).toBeVisible();
    const cents = (text: string) => Number(text.replace(/[^\d,]/g, '').replace(',', '.'));
    const rows = await list.locator('tbody tr:not(.detail) .money').allTextContents();
    const total = await list.locator('tfoot .money').textContent();
    expect(rows.reduce((sum, r) => sum + cents(r), 0)).toBeCloseTo(cents(total!), 2);
    await page.goto('/deudores');
    await expect(page.getByRole('status').filter({ hasText: /deben? \$/ })).toContainText(total!);

    // El Inicio cuenta los mismos socios que Deudores, y de quien más debe se llega a la ficha.
    const everyone = /todos\s*([\d.]+),/i.exec((await page.getByRole('group', { name: 'Meses que debe' }).getByRole('button').first().textContent())!)![1]!;
    await page.goto('/');
    await expect(page.getByRole('link', { name: `Ver los ${everyone} que deben` })).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/famili/i);
    const top = page.getByRole('table', { name: 'Quiénes deben más' }).locator('tbody tr').first();
    const surname = (await top.locator('.open').textContent())!.split(',')[0]!;
    await top.getByRole('link').click();
    const record = page.getByRole('region', { name: 'Ficha' });
    await expect(record.getByRole('heading', { level: 1 })).toContainText(surname);
    await expect(record.getByRole('group', { name: 'Deuda' })).toContainText(/Debe/);

    // La cuota del mes es el mismo número en Inicio y en Cuotas.
    await page.goto('/');
    const kpi = (name: RegExp) => page.locator('.kpi > div').filter({ hasText: name }).locator('.money').first();
    const [collected, missing] = [await kpi(/^Cuota de \w+ cobrada/).textContent(), await kpi(/^Falta cobrar de/).textContent()];
    await page.goto('/cuotas');
    const month = page.getByRole('row').filter({ hasText: new RegExp(new Intl.DateTimeFormat('es-AR', { month: 'long', timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date()), 'i') }).first();
    await expect(month).toContainText(collected!);
    await expect(month).toContainText(missing!);

    await page.goto('/club/actividad');
    const entries = page.locator('#contenido tbody tr');
    await expect(entries).toHaveCount(30);
    await page.getByRole('button', { name: 'Ver más' }).click();
    await expect.poll(() => entries.count()).toBeGreaterThan(30);
  });

  test('dice de quién es una transferencia, sin confundir cuentas con el mismo apellido', async ({ page }) => {
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    await page.goto('/transferencias');
    const dialog = page.getByRole('dialog');
    const description = `TRANSF DE GOMEZ LUIS ${Date.now()}`;
    await page.getByRole('button', { name: 'Cargar transferencias' }).click();
    await dialog.getByLabel('Movimientos').fill(`05/08/2026; ${description}; 1.234,00`);
    await dialog.getByRole('button', { name: 'Cargar 1 transferencia' }).click();
    const row = page.getByRole('row').filter({ hasText: description });
    await expect(row).toContainText('hay que elegir', { timeout: 20_000 });
    await expectNoHorizontalScroll(page);
    await row.getByRole('button').click();
    await expect(dialog.getByRole('radio', { name: /Gómez/ }).first()).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Elegí una cuenta' })).toBeDisabled();
    // No se registra nada: la demo queda como estaba.
    await dialog.getByRole('button', { name: 'No es de un socio' }).click();
    await expect(row).toHaveCount(0);

    // Cada mes dice cuánto se emitió, cuánto se cobró y cuánto falta. Ninguno ofrece completar lo que está completo.
    await page.goto('/cuotas');
    await expect(page.getByRole('row').nth(1)).toContainText(/Falta \$/);
    await expect(page.getByRole('button', { name: /^Emitir/ })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('Socios lista personas, filtra por disciplina y categoría, y la ficha nombra a otros solo si comparten la cuenta', async ({ page }) => {
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    // Un link viejo a la lista sigue andando, con sus filtros.
    await page.goto('/cuentas?estado=IN_ARREARS');
    await expect(page).toHaveURL(/\/socios\?estado=IN_ARREARS$/);
    await page.goto('/socios');
    const count = page.getByRole('status').filter({ hasText: /socios?$/ });
    const all = await count.textContent();
    await page.getByRole('combobox', { name: 'Disciplina' }).selectOption({ label: 'Fútbol' });
    await expect(count).not.toHaveText(all!);
    await page.getByRole('combobox', { name: 'Categoría' }).selectOption({ label: 'Sexta' });
    await expect(page.locator('table:not(.stale) tbody tr').first()).toContainText('Fútbol Sexta');
    for (const row of await page.locator('table:not(.stale) tbody tr').all()) await expect(row).toContainText('Fútbol Sexta');
    await expectNoHorizontalScroll(page);

    // Alta: un socio con su cuenta, sin preguntar por nadie más.
    const surname = `Zeta${Date.now()}`;
    const dialog = page.getByRole('dialog');
    const add = async (name: string, dni: string) => {
      await page.goto('/socios');
      await page.getByRole('button', { name: 'Agregar socio' }).click();
      await dialog.getByLabel('Apellido').fill(surname);
      await dialog.getByLabel('Nombre', { exact: true }).fill(name);
      await dialog.getByLabel(/^DNI/).fill(dni);
      await dialog.getByLabel('Nacimiento (opcional)').fill('2012-03-04');
    };
    const dni = String(Date.now()).slice(-7);
    await add('Ada', `4${dni}`);
    await dialog.getByRole('button', { name: 'Guardar socio' }).click();
    await expect(page.getByRole('heading', { name: `Ada ${surname}` })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Ficha' })).not.toContainText(/famili/i);
    await expect(page.getByText(/Comparte cuenta/)).toHaveCount(0);

    // Compartir la cuenta es opcional, y recién ahí cada ficha nombra a la otra.
    await add('Beto', `5${dni}`);
    await dialog.getByText('Compartir la cuenta con otro socio (opcional)').click();
    await dialog.getByRole('searchbox').fill(surname);
    await dialog.getByRole('button', { name: new RegExp(`${surname}, Ada`) }).click();
    await dialog.getByRole('button', { name: 'Guardar socio' }).click();
    await expect(page.getByRole('heading', { name: `Beto ${surname}` })).toBeVisible();
    await expect(page.getByText(/Comparte cuenta con/)).toContainText(`Ada ${surname}`);
    await page.getByRole('link', { name: `Ada ${surname}` }).click();
    await expect(page.getByText(/Comparte cuenta con/)).toContainText(`Beto ${surname}`);
    await expectNoHorizontalScroll(page);

    // La demo queda como estaba: dos altas más dejarían cuotas del mes sin emitir.
    for (const name of ['Ada', 'Beto']) {
      await page.goto(`/socios?buscar=${surname}`);
      await page.getByRole('link', { name: `${surname}, ${name}` }).click();
      await page.getByRole('button', { name: 'Dar de baja' }).click();
      await dialog.getByRole('button', { name: 'Dar de baja' }).click();
      await expect(page.getByText(`${name} ${surname} ya no es parte del padrón.`)).toBeVisible();
    }
  });

  test('en la ficha registra un pago, lo revierte y anota una promesa', async ({ page }) => {
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    await page.goto('/deudores?meses=2');
    await page.locator('tbody .open').first().click();
    const debt = page.getByRole('group', { name: 'Deuda' });
    const total = debt.locator('.money');
    await expect(total).toContainText('$');
    const before = await total.textContent();
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Registrar \$/ }).click();
    await expect(page.getByText(/Se registró el pago/)).toBeVisible();
    await expect(debt).toContainText('Al día');
    await expectNoHorizontalScroll(page);

    // Revertir vuelve a abrir la deuda; el pago queda en la historia.
    await page.getByRole('button', { name: /^Pago del/ }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revertir' }).click();
    await page.getByRole('dialog').getByLabel('Por qué se revierte').fill('Prueba del recorrido');
    await page.getByRole('dialog').getByRole('button', { name: /^Revertir \$/ }).click();
    await expect(total).toHaveText(before!);
    await expect(page.getByRole('button', { name: /^Pago revertido del/ }).first()).toBeVisible();

    // Con varias personas en la cuenta está detrás de «Más»; en la ficha de un socio, a la vista.
    const more = page.getByRole('button', { name: 'Más', exact: true });
    if (await more.count() > 0) await more.click();
    await page.getByRole('button', { name: 'Anotar promesa' }).click();
    const day = new Date(Date.now() + 5 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    await page.getByRole('dialog').getByLabel('Qué día va a pagar').fill(day);
    await page.getByRole('dialog').getByRole('button', { name: 'Anotar promesa' }).click();
    await expect(page.getByRole('region', { name: 'Ficha' }).locator('header.top')).toContainText('prometió pagar el');
  });

  test('con la letra al 200 % no se corta nada: el menú entero, los importes y el botón de pagar', async ({ page, browser }) => {
    /** Textos y controles que quedan fuera del ancho de la pantalla, salvo dentro de una tabla que se desplaza. */
    const cut = async (target: Page) => {
      await target.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      await target.waitForTimeout(200);
      return target.evaluate(() => [...document.querySelectorAll<HTMLElement>('#root :is(a, button, h1, h2, dt, dd, small, .money, td, th)')]
        .filter((e) => !e.closest('.sr, .skip, .table.scroll'))
        .filter((e) => { const box = e.getBoundingClientRect(); return box.width > 0 && (box.right > document.documentElement.clientWidth + 1 || box.left < -1); })
        .map((e) => e.textContent?.trim().slice(0, 40)));
    };
    /** Cambia de pantalla sin recargar: cada carga completa gasta del tope de pedidos por minuto del ingreso. */
    const open = async (target: Page, path: string) => {
      await target.evaluate((to) => { history.pushState(null, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, path);
      await expect(target.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(target.locator('.skeleton')).toHaveCount(0);
    };
    const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'es-AR' });
    try {
      const member = await context.newPage();
      await login(member, 'familia.gransur@demo.miclub.test');
      await expect(member).toHaveURL(/\/socio$/);
      for (const path of ['/socio', '/socio/pagar', '/socio/recibos', '/socio/ayuda']) {
        await open(member, path);
        expect(await cut(member), path).toEqual([]);
        await expectNoHorizontalScroll(member);
        await expect(member.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Ayuda' })).toBeInViewport({ ratio: 1 });
      }
    } finally {
      await context.close();
    }
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, 'dueno.gransur@demo.miclub.test');
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    // El link más largo de Cuotas: el mes ya emitido al que le faltan muchas.
    let periodId = (_id: string) => {};
    const period = new Promise<string>((resolve) => { periodId = resolve; });
    await page.route('**/billing-periods', async (route) => {
      const response = await route.fetch();
      periodId(((await response.json()) as { billingPeriods: { id: string }[] }).billingPeriods[0]!.id);
      await route.fulfill({ response });
    });
    await page.route('**/billing-periods/incomplete', async (route) => route.fulfill({ json: { incomplete: [{ id: await period, missingCount: 88 }] } }));
    for (const path of ['/', '/deudores', '/socios', '/cuotas', '/transferencias', '/disciplinas', '/club/cobro', '/club/actividad']) {
      await open(page, path);
      if (path === '/cuotas') await expect(page.getByRole('button', { name: /^Emitir las 88 que faltan/ })).toBeVisible();
      expect(await cut(page), path).toEqual([]);
      await expectNoHorizontalScroll(page);
      await expect(page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Más' })).toBeInViewport({ ratio: 1 });
    }

    // Varias cuentas con el mismo nombre: lo que las distingue está en la sugerencia y en el buscador.
    await open(page, '/transferencias');
    await page.getByRole('button', { name: /GOMEZ/ }).first().click();
    const dialog = page.getByRole('dialog', { name: '¿De quién es?' });
    await expect(dialog.getByRole('radio', { name: /Gómez.*DNI terminado en \d{3}/ }).first()).toBeVisible();
    await dialog.getByRole('searchbox').fill('gomez');
    await expect(dialog.locator('.results button').filter({ hasText: /DNI terminado en \d{3}/ }).first()).toBeVisible();
  });

  test('Deudores va primero por meses, y por monto si se pide', async ({ page }) => {
    await login(page, BIG_OWNER);
    await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
    await page.goto('/deudores');
    const rows = page.locator('table:not(.stale) tbody tr');
    await expect(rows.first()).toBeVisible();
    const read = () => rows.evaluateAll((all) => all.slice(0, 30).map((tr) => [parseInt(tr.querySelector('.side')!.textContent!, 10) || 0, Number(tr.querySelector('.money')!.textContent!.replace(/[^\d,]/g, '').replace(',', '.'))] as const));
    const byMonths = await read();
    expect(byMonths).toEqual([...byMonths].sort((a, b) => b[0] - a[0] || b[1] - a[1]));
    await page.getByRole('button', { name: /^Filtros/ }).click();
    await page.getByRole('dialog').getByLabel('Orden').selectOption({ label: 'Mayor deuda' });
    await page.getByRole('dialog').getByRole('button', { name: /^Ver [\d.]+ socio/ }).click();
    await expect(page).toHaveURL(/orden=deuda/);
    await expect(page.locator('table:not(.stale)')).toBeVisible();
    const byAmount = (await read()).map((r) => r[1]);
    expect(byAmount).toEqual([...byAmount].sort((a, b) => b - a));
    expect(byAmount[0]).toBeGreaterThanOrEqual(Math.max(...byMonths.map((r) => r[1])));
  });

  test('la familia mira lo que debe o pagó cada hijo, sus recibos y el carnet', async ({ page }) => {
    await login(page, BIG_FAMILY);
    await expect(page.getByTestId('people')).toContainText(', ');
    const year = page.locator('details').filter({ hasText: 'Mes por mes' });
    if (await year.getAttribute('open') === null) await year.locator('summary').click();
    const groups = page.getByRole('region', { name: /^Cuotas \d{4}$/ }).last().locator('tr.group');
    await expect(groups.first()).toBeVisible();
    expect(await groups.count()).toBeGreaterThan(1);
    await expectNoHorizontalScroll(page);

    // Para pagar, las cuotas van por integrante. Sacar una baja el total.
    await page.getByRole('link', { name: 'Pagar' }).click();
    const people = page.locator('section.dues');
    await expect(people.first()).toBeVisible();
    expect(await people.count()).toBeGreaterThan(1);
    const total = page.getByRole('status').filter({ hasText: 'Total' });
    const all = await total.textContent();
    await people.first().getByRole('checkbox').first().uncheck();
    await expect(total).not.toHaveText(all!);

    await page.getByRole('link', { name: 'Recibos' }).click();
    await page.getByRole('link', { name: /^Recibo del/ }).first().click();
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

test('el aviso de la demo aparece solo si el servidor lo dice, y no tapa el menú ni los diálogos', async ({ page }) => {
  // Todo el recorrido sale de una sola IP y sin pausas: acá ya está cerca del tope de pedidos del ingreso.
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-c', 'DELETE FROM auth."rateLimit"']);
  await page.goto('/ingresar');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('note')).toHaveCount(0);

  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', demo: true } }));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  const banner = page.getByRole('note').filter({ hasText: 'Demo: datos inventados, no se cobra nada' });
  await expect(banner).toBeVisible();
  await login(page, 'dueno.alerces@demo.miclub.test');
  await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible();
  for (const size of ['100%', '200%']) {
    await page.evaluate((to) => { document.documentElement.style.fontSize = to; window.scrollTo(0, 0); }, size);
    await expect(banner).toBeInViewport({ ratio: 1 });
    expect(await banner.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight), size).toBe(true);
    await expectNoHorizontalScroll(page);
    const top = (await banner.boundingBox())!;
    expect((await page.getByRole('main').boundingBox())!.y, size).toBeGreaterThanOrEqual(top.y + top.height - 1);
    await expect(page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Más' })).toBeInViewport({ ratio: 1 });
    // Sigue a la vista al bajar, salvo con la letra agrandada: ahí ocuparía demasiado.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    if (size === '100%') await expect(banner).toBeInViewport({ ratio: 1 });
    else await expect(banner).not.toBeInViewport();
  }
  await page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Socios' }).click();
  await page.getByRole('button', { name: 'Filtros' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // Lo que se ve en el borde de arriba del diálogo es el diálogo, no el aviso.
  expect(await dialog.evaluate((e) => { const box = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(box.left + box.width / 2, Math.max(box.top, 0) + 4)); })).toBe(true);
});

/** Un recargo tarda días en llegar: se corre hacia atrás la cuenta de una familia y se corre el trabajo que los aplica. */
function daysPass(accountName: string) {
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1', '-v', `account=${accountName}`], `
    BEGIN;
    -- Los cargos no se pueden modificar: solo acá, y sin sus controles, para simular que se emitieron en su mes.
    SET LOCAL session_replication_role = replica;
    CREATE TEMP TABLE target ON COMMIT DROP AS
      SELECT a.id, a.organization_id FROM accounts a JOIN organizations o ON o.id = a.organization_id
      WHERE o.name = 'Club Atlético Los Alerces' AND a.name = :'account';
    UPDATE charges SET created_at = due_date - 9 WHERE type = 'FEE' AND account_id IN (SELECT id FROM target);
    UPDATE collection_rules SET late_fee_enabled_on = current_date - 120 WHERE organization_id IN (SELECT organization_id FROM target);
    DELETE FROM jobs WHERE type = 'finance.late-fees';
    COMMIT;`);
  compose(['jobs', 'node', 'dist/jobs.js']);
}

/**
 * Cuántos recargos ve el socio según el día en que corre la prueba. La semilla carga la cuota de este mes y las dos
 * anteriores (tres hasta el día 10), vencen el 10 y el recargo llega el 15. Los de este año figuran aparte; los del
 * año pasado, en enero y febrero, van sumados en «De otros años».
 */
function expectedLateFees() {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })
    .format(new Date()).split('-').map(Number) as [number, number, number];
  const monthsBack = day > 10 ? 2 : 3;
  const thisMonth = day >= 15 ? 1 : 0;
  const total = monthsBack + thisMonth;
  return { total, thisYear: Math.min(total, month - 1 + thisMonth), oldest: new Date(Date.UTC(year, month - 1 - monthsBack, 5)).toISOString().slice(0, 10) };
}

test('el recargo por mora: el dueño lo activa viendo un ejemplo, el socio lo ve aparte, y se anula si pagó en término', async ({ page, browser }) => {
  await login(page, OWNER);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/club');
  await page.getByRole('link', { name: /^Reglas de cobro/ }).click();
  await page.getByLabel('Monto fijo').check();
  await page.getByLabel('Recargo en pesos').fill('1.500');
  await page.getByLabel('Días después del vencimiento').fill('5');
  await expect(page.getByRole('status').filter({ hasText: 'de recargo' })).toContainText('suma $\u00a01.500 de recargo');
  await expect(page.getByText('A las que ya vencieron no se les suma nada')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Guardar reglas' }).click();
  await expect(page.getByText('Reglas guardadas')).toBeVisible();

  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'es-AR' });
  try {
    const member = await context.newPage();
    const goToClub = async () => {
      await login(member, 'socio.doble@demo.miclub.test');
      await member.waitForURL(/\/(socio|entrar)/);
      const clubs = member.getByRole('combobox').first();
      if (await clubs.isVisible().catch(() => false)) await clubs.selectOption({ label: 'Club Atlético Los Alerces' });
    };
    await goToClub();
    const accountName = (await member.getByRole('heading', { level: 1 }).textContent())!;
    const overdue = async () => Number((await member.getByText(/ya venció/).first().innerText()).replace(/\D/g, ''));
    const before = await overdue();
    daysPass(accountName);
    await member.reload();
    const owed = member.getByRole('region', { name: 'Qué debés' });
    const lateFees = expectedLateFees();
    const sees = async (thisYear: number, total: number) => {
      if (thisYear > 0) {
        const amount = (thisYear * 1500).toLocaleString('es-AR').replace('.', '\\.');
        await expect(owed).toContainText(new RegExp(`Recargo por mora.*\\$\u00a0${amount}`));
      } else await expect(owed.getByText('Recargo por mora')).toHaveCount(0);
      if (total > thisYear) await expect(owed).toContainText('De otros años');
    };
    // Uno por cuota atrasada: lo vencido, que es todo de cuotas iguales, sube $ 1.500 por cada una.
    await expect.poll(async () => await overdue() - before).toBe(lateFees.total * 1500);
    await sees(lateFees.thisYear, lateFees.total);
    await expectNoHorizontalScroll(member);

    // Había pagado la cuota más vieja en término, pero el club lo carga recién ahora: queda para revisar.
    await page.goto('/socios');
    await page.getByRole('searchbox').fill('Funes');
    await page.getByRole('link', { name: /Funes/ }).first().click();
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    const payment = page.getByRole('dialog');
    await payment.getByRole('button', { name: /^Solo Cuota/ }).click();
    await payment.getByLabel('Fecha').fill(lateFees.oldest);
    await payment.getByRole('button', { name: /^Registrar \$/ }).click();
    await expect(page.getByText('Se registró el pago')).toBeVisible();

    await page.goto('/');
    await page.getByRole('link', { name: /recargo por mora para revisar/ }).click();
    const row = page.getByRole('row').filter({ hasText: 'Funes' });
    await expect(row).toContainText('Recargo por mora');
    await expectNoHorizontalScroll(page);
    await row.getByRole('button', { name: /^Anular/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Deja de deber $\u00a01.500');
    await dialog.getByRole('button', { name: /^Anular \$/ }).click();
    await expect(page.getByText('Se anuló el recargo de $\u00a01.500')).toBeVisible();
    await expect(page.getByText('No hay recargos para revisar')).toBeVisible();

    // Al apagarlo, los que ya se cobraron siguen en la cuenta.
    await page.goto('/club/reglas');
    await page.getByLabel('Sin recargo').check();
    await page.getByRole('button', { name: 'Guardar reglas' }).click();
    await expect(page.getByText('Reglas guardadas')).toBeVisible();
    await member.reload();
    await sees(Math.min(lateFees.thisYear, lateFees.total - 1), lateFees.total - 1);
  } finally {
    await context.close();
  }
});

/** El código que mostraría la aplicación del teléfono (RFC 6238). `ahead: 1` es el siguiente, que el servidor ya acepta. */
function appCode(key: string, ahead = 0): string {
  const bits = [...key.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const wrongCode = (key: string) => String((Number(appCode(key)) + 500_000) % 1_000_000).padStart(6, '0');

/** Deja la cuenta de ejemplo sin segundo paso y sin intentos contados. */
function withoutTwoFactor(email: string) {
  compose(['db', 'psql', '-q', '-U', 'postgres', '-d', 'miclub', '-v', 'ON_ERROR_STOP=1', '-v', `email=${email}`], `
    DELETE FROM auth."twoFactor" WHERE "userId" IN (SELECT id FROM auth."user" WHERE email = :'email');
    UPDATE auth."user" SET "twoFactorEnabled" = false WHERE email = :'email';
    DELETE FROM auth.attempt_counter WHERE key LIKE '2fa:%';
    DELETE FROM auth."rateLimit";`);
}

/** Activa el ingreso en dos pasos desde su pantalla. Devuelve la clave, los códigos de recuperación y el código usado. */
async function activate(page: Page) {
  await page.getByRole('button', { name: 'Activar' }).click();
  await page.getByLabel('Tu contraseña').fill('no-es-la-mia');
  await page.getByRole('button', { name: 'Seguir' }).click();
  await expect(page.getByRole('alert')).toContainText('La contraseña no es correcta');
  await page.getByLabel('Tu contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Seguir' }).click();
  await expect(page.getByRole('img', { name: 'Código QR para la aplicación de códigos' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrila desde acá' })).toHaveAttribute('href', /^otpauth:\/\/totp\//);
  await expectNoHorizontalScroll(page);
  const shown = page.locator('dt:text-is("Clave") + dd > span');
  const key = await shown.innerText();
  // «Copiar» va debajo de la clave y no la tapa, tampoco en un celular angosto.
  const size = page.viewportSize()!;
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const [text, copy] = await Promise.all([shown.boundingBox(), page.getByRole('button', { name: 'Copiar la clave' }).boundingBox()]);
    expect(copy!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
  }
  await page.setViewportSize(size);
  await page.getByRole('button', { name: 'Ya la agregué' }).click();

  // Sin decir que los guardó, no se sigue.
  const next = page.getByRole('button', { name: 'Seguir' });
  await expect(next).toBeDisabled();
  const codes = await page.getByRole('list', { name: 'Códigos de recuperación' }).getByRole('listitem').allInnerTexts();
  expect(codes).toHaveLength(10);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar' }).click()]);
  const saved = readFileSync(await file.path(), 'utf8');
  for (const code of codes) expect(saved).toContain(code);
  await expectNoHorizontalScroll(page);
  await page.getByLabel('Ya los guardé').check();
  await next.click();

  await page.getByLabel('Código de la aplicación').fill(wrongCode(key));
  await page.getByRole('button', { name: 'Activar' }).click();
  await expect(page.getByRole('alert')).toContainText('la hora del teléfono esté en automático');
  await expect(page.getByLabel('Código de la aplicación')).toBeFocused();
  const used = appCode(key);
  await page.getByLabel('Código de la aplicación').fill(used);
  await page.getByRole('button', { name: 'Activar' }).click();
  await expect(page.getByText('esperá a que la aplicación muestre el siguiente')).toBeVisible();
  await expect(page.getByText('Está activo.')).toBeVisible();
  return { key, codes, used };
}

test('el ingreso en dos pasos: activarlo, ingresar con el código, quedar frenado, códigos nuevos y desactivarlo', async ({ page, browser }) => {
  test.slow();
  const EMAIL = 'cobrador.alerces@demo.miclub.test';
  withoutTwoFactor(EMAIL);
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'es-AR' });
  try {
    await login(page, EMAIL);
    await expect(page).not.toHaveURL(/ingresar/);
    await page.goto('/club');
    await page.getByRole('link', { name: /^Ingreso en dos pasos/ }).click();
    const { key, used } = await activate(page);
    // Sigue adentro: la sesión nueva sirve para lo de siempre.
    await page.goto('/socios');
    await expect(page.getByRole('heading', { name: 'Socios' })).toBeVisible();

    const phone = await context.newPage();
    const field = phone.getByLabel('Código de la aplicación');
    const enter = phone.getByRole('button', { name: 'Ingresar' });
    const attempt = async (code: string) => { await field.fill(code); await enter.click(); };
    await login(phone, EMAIL);
    await expect(phone.getByRole('heading', { name: 'Escribí tu código' })).toBeVisible();
    await expect(field).toBeFocused();
    await expectNoHorizontalScroll(phone);
    // Todavía no entró: con la contraseña sola no hay sesión.
    expect((await phone.request.get('/api/auth/token')).status()).toBe(401);
    // El código con el que lo activó ya se usó.
    await attempt(used);
    await expect(phone.getByRole('alert')).toContainText('Esperá a que la aplicación muestre el siguiente');
    await expect(field).toBeFocused();
    await attempt(appCode(key, 1));
    await expect(phone).not.toHaveURL(/ingresar/);
    await expect(phone.getByRole('main')).toBeFocused();
    await phone.context().clearCookies();

    // Cinco códigos equivocados: hay que esperar, también si vuelve a poner la contraseña.
    await login(phone, EMAIL);
    for (let i = 0; i < 5; i += 1) {
      await attempt(wrongCode(key));
      await expect(phone.getByRole('alert')).toContainText('Ese código no sirve');
    }
    await attempt(wrongCode(key));
    await expect(phone.getByRole('alert')).toContainText('también sirve un código de recuperación');
    await expect(phone.getByRole('heading', { name: 'Escribí tu código' })).toBeVisible();
    await login(phone, EMAIL);
    await attempt(wrongCode(key));
    await expect(phone.getByRole('alert')).toContainText('también sirve un código de recuperación');

    // Quien ya estaba adentro no se entera, y puede pedir códigos nuevos: los guarda antes de terminar.
    await page.goto('/club/ingreso');
    await page.getByRole('button', { name: 'Pedir códigos de recuperación nuevos' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Tu contraseña').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Pedir códigos nuevos' }).click();
    await expect(page.getByRole('heading', { name: 'Tus códigos nuevos' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Listo' })).toBeDisabled();
    await page.getByLabel('Ya los guardé').check();
    await page.getByRole('button', { name: 'Listo' }).click();

    // Con la opción apagada, quien lo tiene activo lo sigue viendo y lo puede desactivar.
    await page.route('**/api/auth/get-session', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), twoFactorAvailable: false } });
    });
    await page.goto('/club/ingreso');
    await page.getByRole('button', { name: 'Desactivar' }).click();
    await dialog.getByLabel('Tu contraseña').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Desactivar' }).click();
    await expect(page.getByText('Ya no te pedimos el código')).toBeVisible();
    // Y quien no lo tiene, no lo ve en ningún lado.
    await expect(page.getByRole('heading', { name: 'Todavía no está disponible' })).toBeVisible();
    await page.goto('/club');
    await expect(page.getByRole('link', { name: /^Ayuda/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /dos pasos/ })).toHaveCount(0);

    await phone.goto('about:blank');
    await login(phone, EMAIL);
    await expect(phone).not.toHaveURL(/ingresar/);
  } finally {
    withoutTwoFactor(EMAIL);
    await context.close();
  }
});

test('el socio también lo puede activar, e ingresa con un código de recuperación si perdió el teléfono', async ({ page, browser }) => {
  test.slow();
  withoutTwoFactor(FAMILY);
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, locale: 'es-AR' });
  try {
    await login(page, FAMILY);
    await page.getByRole('link', { name: 'Ingreso en dos pasos' }).click();
    const { codes } = await activate(page);

    const other = await context.newPage();
    await login(other, FAMILY);
    await other.getByText('No tengo el teléfono ni los códigos').click();
    await expect(other.getByText('Hablá con quien administra tu club')).toBeVisible();
    await expectNoHorizontalScroll(other);
    await other.getByRole('button', { name: 'Usar un código de recuperación' }).click();
    const field = other.getByLabel('Código de recuperación');
    await expect(field).toBeFocused();
    // Escrito sin el guion también vale.
    await field.fill(codes[0]!.replace('-', ' '));
    await other.getByLabel('No volver a pedirlo en este dispositivo por 30 días').check();
    await other.getByRole('button', { name: 'Ingresar' }).click();
    await expect(other).toHaveURL(/\/socio$/);

    // Ese dispositivo queda como de confianza; en otro, el mismo código ya no sirve.
    await other.getByRole('button', { name: 'Salir' }).click();
    await login(other, FAMILY);
    await expect(other).toHaveURL(/\/socio$/);
    await context.clearCookies();
    await login(other, FAMILY);
    await other.getByRole('button', { name: 'Usar un código de recuperación' }).click();
    await field.fill(codes[0]!);
    await other.getByRole('button', { name: 'Ingresar' }).click();
    await expect(other.getByRole('alert')).toContainText('Cada uno sirve una sola vez');
  } finally {
    withoutTwoFactor(FAMILY);
    await context.close();
  }
});
