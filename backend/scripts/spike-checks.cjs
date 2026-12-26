/* Pruebas del spike Better Auth. Uso: node scripts/spike-checks.cjs  (requiere `npm run build`, la base y las variables de $TEMP/env.sh). */
const { spawn } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dist = (m) => require(path.join(root, 'dist', m));
const { Client } = require('pg');
const jose = require('jose');

const E = process.env;
const log = (k, v) => console.log(`[${k}] ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
const logs = { A: [], B: [], C: [] };

function startServer(name, port, extra = {}) {
  const c = spawn(process.execPath, ['dist/server.js'], { cwd: root, env: { ...E, PORT: String(port), AUTH_BASE_URL: 'http://localhost:4155', SUPABASE_URL: 'http://localhost:4155', ...extra } });
  c.stdout.on('data', (d) => logs[name].push(String(d)));
  c.stderr.on('data', (d) => logs[name].push(String(d)));
  children.push(c);
  return c;
}
const url = (port, p) => `http://localhost:${port}${p}`;
async function post(port, p, body, headers = {}) {
  return fetch(url(port, p), { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', origin: 'http://localhost:4155', ...headers }, body: JSON.stringify(body ?? {}) });
}
async function signIn(port, email, password, headers = {}) {
  const r = await post(port, '/auth/v1/sign-in/email', { email, password }, headers);
  return { status: r.status, token: r.headers.get('set-auth-token'), cookie: (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; '), body: await r.json().catch(() => null) };
}
const bearer = (t) => ({ authorization: `Bearer ${t}` });

async function main() {
  const admin = new Client({ connectionString: E.DATABASE_URL });
  await admin.connect();
  await admin.query('TRUNCATE auth."rateLimit", auth.session, auth.account, auth.verification, auth.email_outbox, auth."user" CASCADE');
  await admin.query('TRUNCATE users, organizations CASCADE').catch(() => {});

  startServer('A', 4155); startServer('B', 4156); startServer('C', 4157, { AUTH_IP_HEADERS: 'x-real-ip' });
  for (let i = 0; i < 40; i++) { try { if ((await fetch(url(4157, '/health'))).ok && (await fetch(url(4156, '/health'))).ok && (await fetch(url(4155, '/health'))).ok) break; } catch {} await sleep(300); }
  log('1.boot', { A: logs.A.join('').slice(0, 200), warnings: logs.A.join('').match(/Warning/g)?.length ?? 0 });

  // ---- 5. alta cerrada / creación desde el servidor
  const { buildIdentity } = dist('modules/auth/identity.js');
  const id = buildIdentity(E);
  const pw = 'correct-horse-battery';
  const r5 = {};
  try { await id.auth.api.signUpEmail({ body: { email: 'x@club.test', password: pw, name: 'X' } }); r5.signUpEmail_server = 'CREÓ (no debería)'; } catch (e) { r5.signUpEmail_server = `bloqueado: ${e.body?.code ?? e.message}`; }
  const rHttp = await post(4155, '/auth/v1/sign-up/email', { email: 'y@club.test', password: pw, name: 'Y' });
  r5.signUp_http = `${rHttp.status} ${(await rHttp.json()).code}`;
  try { const u = await id.auth.api.createUser({ body: { email: 'owner@club.test', password: pw, name: 'Owner', role: 'user' } }); r5.admin_createUser_sin_sesion = `creó ${u.user.id}`; } catch (e) { r5.admin_createUser_sin_sesion = `falla: ${e.status ?? ''} ${e.body?.code ?? e.message}`; }
  const ctx = await id.auth.$context;
  const hash = await ctx.password.hash(pw);
  const u = await ctx.internalAdapter.createUser({ email: 'owner2@club.test', name: 'Owner2', emailVerified: true });
  await ctx.internalAdapter.linkAccount({ userId: u.id, providerId: 'credential', accountId: u.id, password: hash });
  r5.internalAdapter_createUser = `creó ${u.id}`;
  const rows = (await admin.query('select id, email, "emailVerified" from auth."user" order by email')).rows;
  r5.usuarios = rows.map((r) => r.email);
  log('5.alta_cerrada', r5);
  const owner = rows.find((r) => r.email === 'owner2@club.test');
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  log('3.uuid', { id: owner.id, es_uuid: uuidRe.test(owner.id), tipo_columna: (await admin.query("select data_type from information_schema.columns where table_schema='auth' and table_name='user' and column_name='id'")).rows[0].data_type });

  // seed de dominio
  const org = (await admin.query("insert into organizations(name,slug) values ('Club Spike','club-spike') returning id")).rows[0].id;
  const usr = (await admin.query('insert into users(auth_user_id,email) values ($1,$2) returning id', [owner.id, 'owner2@club.test'])).rows[0].id;
  await admin.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'OWNER')", [org, usr]);

  // ---- 4. JWT
  const si = await signIn(4155, 'owner2@club.test', pw);
  const t = await (await fetch(url(4155, '/auth/v1/token'), { headers: bearer(si.token) })).json();
  const jwt = t.token;
  const [h, p] = jwt.split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url')));
  log('4.jwt_claims', { header: h, iss: p.iss, aud: p.aud, sub_eq_user_id: p.sub === owner.id, role: p.role, ttl_s: p.exp - p.iat });
  const { readAuthConfig, verifyAccessToken } = dist('modules/auth/accessToken.js');
  const cfg = readAuthConfig(E);
  const tryV = async (name, tok) => { try { const r = await verifyAccessToken(tok, cfg); return `${name}: ACEPTADO ${r.authUserId === owner.id ? '(sub ok)' : ''}`; } catch (e) { return `${name}: rechazado ${e.status ?? ''} ${e.message}`; } };
  const res4 = [await tryV('valido', jwt)];
  const mk = async (over) => { const o = buildIdentity(E, { jwtOverride: over }); const r = await o.auth.api.getToken({ headers: new Headers({ cookie: si.cookie }) }); await o.pool.end(); return r.token; };
  const expired = await mk({ expirationTime: '1s' }); await sleep(2500);
  res4.push(await tryV('vencido(1s, +2.5s)', expired));
  res4.push(await tryV('audiencia_incorrecta', await mk({ audience: 'otra-api' })));
  res4.push(await tryV('emisor_incorrecto', await mk({ issuer: 'http://localhost:4155/otro' })));
  const { privateKey } = await jose.generateKeyPair('ES256');
  const forged = await new jose.SignJWT({ role: 'authenticated', email: 'owner2@club.test' }).setProtectedHeader({ alg: 'ES256', kid: h.kid }).setIssuer(p.iss).setAudience('authenticated').setSubject(owner.id).setExpirationTime('10m').sign(privateKey);
  res4.push(await tryV('otra_clave_mismo_kid', forged));
  const forged2 = await new jose.SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'ES256', kid: 'inventado' }).setIssuer(p.iss).setAudience('authenticated').setSubject(owner.id).setExpirationTime('10m').sign(privateKey);
  res4.push(await tryV('otra_clave_otro_kid', forged2));
  const hs = await new jose.SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setIssuer(p.iss).setAudience('authenticated').setSubject(owner.id).setExpirationTime('10m').sign(new TextEncoder().encode(E.BETTER_AUTH_SECRET));
  res4.push(await tryV('HS256_con_el_secret', hs));
  res4.push(await tryV('alg_none', `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ iss: p.iss, aud: 'authenticated', sub: owner.id, role: 'authenticated', exp: 9999999999 })).toString('base64url')}.`));
  log('4.jwt_verify_accessToken.ts_SIN_modificar', res4);
  const s1 = await fetch(url(4155, '/session'), { headers: { ...bearer(jwt), 'x-organization-id': org } });
  const s2 = await fetch(url(4155, '/session/organizaciones'), { headers: bearer(jwt) });
  log('4.e2e', { 'GET /session': `${s1.status} ${await s1.text()}`, 'GET /session/organizaciones': `${s2.status} ${await s2.text()}` });
  const s3 = await fetch(url(4156, '/session'), { headers: { ...bearer(jwt), 'x-organization-id': org } });
  log('4.e2e_otra_replica_B', s3.status);

  // ---- 6a. logout / revocación
  const gs = async (tok) => (await fetch(url(4155, '/auth/v1/get-session'), { headers: bearer(tok) })).text();
  const before = (await gs(si.token)).slice(0, 40);
  const so = await post(4155, '/auth/v1/sign-out', {}, bearer(si.token));
  const after = await gs(si.token);
  const tk = await fetch(url(4155, '/auth/v1/token'), { headers: bearer(si.token) });
  const sAfter = await fetch(url(4155, '/session'), { headers: { ...bearer(jwt), 'x-organization-id': org } });
  const v = await tryV('jwt_emitido_antes_del_logout', jwt);
  log('6.logout', { get_session_antes: before, sign_out: so.status, get_session_despues: after, token_nuevo_despues: tk.status, jwt_viejo_en_API: `GET /session -> ${sAfter.status}`, verify: v });
  const sdb = (await admin.query('select count(*)::int c from auth.session')).rows[0].c;
  log('6.session_en_db_tras_signout', sdb);
  // revoke-sessions (todas)
  const a1 = await signIn(4155, 'owner2@club.test', pw), a2 = await signIn(4155, 'owner2@club.test', pw);
  const rv = await post(4155, '/auth/v1/revoke-sessions', {}, bearer(a1.token));
  log('6.revoke_sessions', { status: rv.status, sesion1: await gs(a1.token), sesion2: await gs(a2.token) });

  // ---- 6b. reset de contraseña
  await sleep(11000);
  const alive = await signIn(4155, 'owner2@club.test', pw);
  const rawTok = (await admin.query('select token from auth.session order by "createdAt" desc limit 1')).rows[0].token;
  log('6.almacenamiento_token', { cliente: alive.token.slice(0, 12) + '…', db_igual_prefijo: alive.token.startsWith(rawTok), db_token_largo: rawTok.length, cliente_largo: alive.token.length });
  const aliveJwt = (await (await fetch(url(4155, '/auth/v1/token'), { headers: bearer(alive.token) })).json()).token;
  const rq = async (email) => { const t0 = Date.now(); const r = await post(4155, '/auth/v1/request-password-reset', { email, redirectTo: 'http://localhost:4155/reset' }); return { status: r.status, body: await r.text(), ms: Date.now() - t0 }; };
  await sleep(11000); const e1 = await rq('owner2@club.test'), e1b = await rq('owner2@club.test'); await sleep(11000); const e2 = await rq('no-existe@club.test'), e2b = await rq('no-existe@club.test');
  log('6.reset_enumeracion', { existente: [e1, e1b], inexistente: [e2, e2b] });
  const ob = (await admin.query('select * from auth.email_outbox order by created_at')).rows;
  log('6.outbox', { filas: ob.length, destinatarios: ob.map((r) => r.to_email), link: ob[ob.length - 1]?.link });
  const link = ob[ob.length - 1].link; const token = link.split('/reset-password/')[1].split('?')[0];
  const g = await fetch(link, { redirect: 'manual' });
  log('6.click_link', { status: g.status, location: g.headers.get('location') });
  const short = await post(4155, '/auth/v1/reset-password', { newPassword: 'corta', token });
  log('6.reset_pass_corta', { status: short.status, body: await short.text() });
  await sleep(11000);
  const ok = await post(4155, '/auth/v1/reset-password', { newPassword: 'nueva-clave-segura-1', token });
  const again = await post(4155, '/auth/v1/reset-password', { newPassword: 'otra-clave-segura-2', token });
  log('6.reset', { primer_uso: ok.status, segundo_uso: `${again.status} ${await again.text()}`, sesion_vieja: await gs(alive.token) });
  await sleep(11000);
  const lv = (await signIn(4155, 'owner2@club.test', pw)).status; const ln = (await signIn(4155, 'owner2@club.test', 'nueva-clave-segura-1')).status;
  log('6.login_tras_reset', { clave_vieja: lv, clave_nueva: ln });
  log('6.jwt_previo_al_reset_en_API', `GET /session -> ${(await fetch(url(4155, '/session'), { headers: { ...bearer(aliveJwt), 'x-organization-id': org } })).status}`);
  const leak = Object.values(logs).flat().join('').includes(token);
  log('6.token_de_reset_en_logs_del_servidor', leak ? 'SÍ APARECE' : 'no aparece');
  const leakPath = logs.A.join('').split('\n').filter((l) => l.includes('reset-password')).map((l) => l.slice(0, 220));
  log('6.log_lineas_reset', leakPath);

  // ---- 6c. rate limit con réplicas
  await sleep(11000);
  const xff = { 'x-forwarded-for': '203.0.113.9' };
  const bad = (port, h) => signIn(port, 'owner2@club.test', 'mala-clave-123456', h).then((r) => r.status);
  const seq = [await bad(4155, xff), await bad(4156, xff), await bad(4155, xff), await bad(4156, xff), await bad(4155, xff)];
  log('6.rate_limit_2_replicas_misma_IP', { statuses_A_B_A_B_A: seq, filas_rateLimit: (await admin.query('select key,count from auth."rateLimit"')).rows });
  await sleep(11000);
  const spoof = []; for (let i = 0; i < 8; i++) spoof.push(await bad(4155, { 'x-forwarded-for': `198.51.100.${i + 1}` }));
  log('6.rate_limit_XFF_falsificado_default', spoof);
  await sleep(11000);
  const spoofC = []; for (let i = 0; i < 6; i++) spoofC.push(await bad(4157, { 'x-forwarded-for': `198.51.100.${i + 1}`, 'x-real-ip': '192.0.2.77' }));
  log('6.rate_limit_con_ipAddressHeaders=x-real-ip', spoofC);

  // ---- hash / token en DB
  const dbs = (await admin.query('select substr(a.password,1,12) pw, (select count(*) from auth.session) s from auth.account a limit 1')).rows[0];
  const tokDb = (await admin.query('select token from auth.session limit 1')).rows[0]?.token;
  log('6.almacenamiento', { password_prefijo: dbs.pw, token_de_sesion_en_db_igual_al_del_cliente: [alive.token, a1.token, a2.token].some((x) => x && tokDb && x.startsWith(tokDb)) });

  await admin.end(); await id.pool.end();
}
main().catch((e) => { console.error('FALLÓ', e); process.exitCode = 1; }).finally(() => { children.forEach((c) => c.kill()); setTimeout(() => process.exit(), 500); });
