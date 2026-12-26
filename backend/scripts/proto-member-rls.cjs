/*
 * Prototipo (descartable) del aislamiento del SOCIO: RLS por club + por cuenta vinculada.
 * Usa un esquema `proto` dentro de una transacción que termina en ROLLBACK. Crea y borra el rol `proto_member`.
 * Uso: DATABASE_URL=<superuser> node scripts/proto-member-rls.cjs
 */
const { Client } = require('pg');
const SQL = String.raw`
CREATE SCHEMA proto;
CREATE TABLE proto.accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, name text NOT NULL);
CREATE TABLE proto.people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, account_id uuid NOT NULL REFERENCES proto.accounts(id), first_name text NOT NULL, dni text);
CREATE TABLE proto.charges (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, account_id uuid NOT NULL REFERENCES proto.accounts(id), amount_cents bigint NOT NULL);
CREATE TABLE proto.person_user_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, person_id uuid NOT NULL REFERENCES proto.people(id), user_id uuid NOT NULL, invitation_id uuid, created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz, UNIQUE (person_id, user_id));
CREATE TABLE proto.person_invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, person_id uuid NOT NULL REFERENCES proto.people(id), invited_email text NOT NULL, token_hash bytea NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz, created_by uuid NOT NULL);

CREATE FUNCTION proto.current_user_id() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $f$;
CREATE FUNCTION proto.current_org() RETURNS uuid LANGUAGE sql STABLE AS $f$ SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid $f$;
-- Cuentas a las que el usuario actual está vinculado EN el club actual (vínculo vigente).
CREATE FUNCTION proto.member_account_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = proto, pg_catalog AS $f$
  SELECT p.account_id FROM person_user_links l JOIN people p ON p.id = l.person_id
  WHERE l.user_id = current_user_id() AND l.organization_id = current_org() AND p.organization_id = current_org() AND l.revoked_at IS NULL $f$;
-- Único camino para crear un vínculo: token de invitación + email verificado que coincide.
CREATE FUNCTION proto.accept_invitation(p_token bytea, p_user_id uuid, p_verified_email text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = proto, pg_catalog AS $f$
DECLARE inv person_invitations%ROWTYPE; link_id uuid;
BEGIN
  SELECT * INTO inv FROM person_invitations WHERE token_hash = sha256(p_token) FOR UPDATE;
  IF NOT FOUND OR inv.used_at IS NOT NULL OR inv.expires_at < now() OR lower(inv.invited_email) <> lower(p_verified_email) THEN RETURN NULL; END IF;
  UPDATE person_invitations SET used_at = now() WHERE id = inv.id;
  INSERT INTO person_user_links (organization_id, person_id, user_id, invitation_id) VALUES (inv.organization_id, inv.person_id, p_user_id, inv.id) RETURNING id INTO link_id;
  RETURN link_id;
END $f$;

DO $r$ BEGIN CREATE ROLE proto_member NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $r$;
DO $r$ BEGIN CREATE ROLE proto_staff NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $r$;
GRANT USAGE ON SCHEMA proto TO proto_staff; GRANT ALL ON ALL TABLES IN SCHEMA proto TO proto_staff; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA proto TO proto_staff;
REVOKE EXECUTE ON FUNCTION proto.accept_invitation(bytea, uuid, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA proto TO proto_member;
GRANT SELECT ON proto.accounts, proto.people, proto.charges, proto.person_user_links TO proto_member;
GRANT EXECUTE ON FUNCTION proto.current_user_id(), proto.current_org() TO proto_member;
GRANT EXECUTE ON FUNCTION proto.member_account_ids() TO proto_member;

DO $r$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['accounts','people','charges','person_user_links','person_invitations'] LOOP
  EXECUTE format('ALTER TABLE proto.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('ALTER TABLE proto.%I FORCE ROW LEVEL SECURITY', t); END LOOP; END $r$;
CREATE POLICY m_accounts ON proto.accounts FOR SELECT TO proto_member USING (organization_id = proto.current_org() AND id IN (SELECT proto.member_account_ids()));
CREATE POLICY m_people   ON proto.people   FOR SELECT TO proto_member USING (organization_id = proto.current_org() AND account_id IN (SELECT proto.member_account_ids()));
CREATE POLICY m_charges  ON proto.charges  FOR SELECT TO proto_member USING (organization_id = proto.current_org() AND account_id IN (SELECT proto.member_account_ids()));
CREATE POLICY m_links    ON proto.person_user_links FOR SELECT TO proto_member USING (organization_id = proto.current_org() AND user_id = proto.current_user_id());
-- Staff (rol del backend administrativo, simulado con el dueño del esquema): ve todo el club, no el resto.
CREATE POLICY s_all ON proto.accounts FOR ALL TO proto_staff USING (organization_id = proto.current_org());
CREATE POLICY s_all ON proto.people FOR ALL TO proto_staff USING (organization_id = proto.current_org());
CREATE POLICY s_all ON proto.charges FOR ALL TO proto_staff USING (organization_id = proto.current_org());
CREATE POLICY s_all ON proto.person_user_links FOR ALL TO proto_staff USING (organization_id = proto.current_org());
CREATE POLICY s_all ON proto.person_invitations FOR ALL TO proto_staff USING (organization_id = proto.current_org());
`;
const C1 = '11111111-1111-4111-8111-111111111111', C2 = '22222222-2222-4222-8222-222222222222';
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', U2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', U3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  await c.query('BEGIN'); await c.query(SQL);
  const id = async (q, p) => (await c.query(q, p)).rows[0].id;
  const acc = (org, n) => id('INSERT INTO proto.accounts(organization_id,name) VALUES ($1,$2) RETURNING id', [org, n]);
  const per = (org, a, n, dni) => id('INSERT INTO proto.people(organization_id,account_id,first_name,dni) VALUES ($1,$2,$3,$4) RETURNING id', [org, a, n, dni]);
  const chg = (org, a) => c.query('INSERT INTO proto.charges(organization_id,account_id,amount_cents) VALUES ($1,$2,1500000)', [org, a]);
  const A1 = await acc(C1, 'Familia Pérez (C1)'), A2 = await acc(C1, 'Familia Gómez (C1)'), A3 = await acc(C2, 'Ruiz (C2)');
  const padre = await per(C1, A1, 'Padre', '20111222'), h1 = await per(C1, A1, 'Hijo1', null), h2 = await per(C1, A1, 'Hijo2', null);
  const gomez = await per(C1, A2, 'Gómez', '30333444'), ruiz = await per(C2, A3, 'Ruiz', '40555666');
  for (const [o, a] of [[C1, A1], [C1, A2], [C2, A3]]) await chg(o, a);
  const link = (org, p, u) => c.query('INSERT INTO proto.person_user_links(organization_id,person_id,user_id) VALUES ($1,$2,$3)', [org, p, u]);
  await link(C1, padre, U1); await link(C1, gomez, U2); await link(C2, ruiz, U2);
  const out = [];
  const as = async (role, org, user, fn) => {
    await c.query('SAVEPOINT s'); try {
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      await c.query("SELECT set_config('app.organization_id',$1,true), set_config('app.user_id',$2,true)", [org ?? '', user ?? '']);
      return await fn();
    } catch (e) { return `ERROR: ${e.message}`; } finally { await c.query('ROLLBACK TO s'); await c.query('RESET ROLE'); }
  };
  const cnt = (t) => async () => Number((await c.query(`SELECT count(*) n FROM proto.${t}`)).rows[0].n);
  const rec = async (name, v) => out.push(`${name}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  await rec('1. padre U1 (padre+2 hijos, misma cuenta) en C1 como socio: cuentas/personas/cargos', [await as('proto_member', C1, U1, cnt('accounts')), await as('proto_member', C1, U1, cnt('people')), await as('proto_member', C1, U1, cnt('charges'))] + '  (esperado 1/3/1)');
  await rec('2. U1 en C2 (sin vínculo allí): cuentas/personas', [await as('proto_member', C2, U1, cnt('accounts')), await as('proto_member', C2, U1, cnt('people'))] + '  (esperado 0/0)');
  await rec('3. U2 socio de dos clubes: en C1 / en C2 (cuentas)', [await as('proto_member', C1, U2, cnt('accounts')), await as('proto_member', C2, U2, cnt('accounts'))] + '  (esperado 1/1, cada una la suya)');
  await rec('4. U2 en C1 ve el nombre de la cuenta', await as('proto_member', C1, U2, async () => (await c.query('SELECT name FROM proto.accounts')).rows.map((r) => r.name)));
  await rec('5. sin app.user_id (falla cerrado): cuentas', await as('proto_member', C1, '', cnt('accounts')));
  await rec('6. sin app.organization_id: cuentas', await as('proto_member', '', U1, cnt('accounts')));
  await rec('7. U3 sin vínculos: cuentas/personas', [await as('proto_member', C1, U3, cnt('accounts')), await as('proto_member', C1, U3, cnt('people'))] + '  (esperado 0/0)');
  await rec('8. socio intenta INSERT en vínculos (autovincularse)', await as('proto_member', C1, U3, () => c.query('INSERT INTO proto.person_user_links(organization_id,person_id,user_id) VALUES ($1,$2,$3)', [C1, gomez, U3])));
  await rec('9. socio intenta UPDATE en cargos', await as('proto_member', C1, U1, () => c.query('UPDATE proto.charges SET amount_cents = 1')));
  await rec('10. socio ve vínculos ajenos (links visibles para U1)', await as('proto_member', C1, U1, cnt('person_user_links')));
  await rec('11. socio lee invitaciones', await as('proto_member', C1, U1, cnt('person_invitations')));
  await rec('12. mismo U1 también staff en C1: como staff ve cuentas del club / como socio', [await as('proto_staff', C1, U1, cnt('accounts')), await as('proto_member', C1, U1, cnt('accounts'))] + '  (esperado 2/1)');
  await rec('13. staff en C1 no ve C2', await as('proto_staff', C1, U1, async () => Number((await c.query('SELECT count(*) n FROM proto.accounts WHERE organization_id = $1', [C2])).rows[0].n)));
  // invitaciones
  const tok = Buffer.from('token-secreto-de-prueba-123456789');
  const inv = (email, exp) => c.query("INSERT INTO proto.person_invitations(organization_id,person_id,invited_email,token_hash,expires_at,created_by) VALUES ($1,$2,$3,sha256($4),now()+$5::interval,$6)", [C1, gomez, email, tok, exp, U1]);
  const acceptAs = (t, user, email) => as('proto_staff', C1, user, async () => (await c.query('SELECT proto.accept_invitation($1,$2,$3) r', [t, user, email])).rows[0].r);
  await inv('gomez@mail.test', '1 day');
  await rec('14. aceptar con token equivocado (adivinando)', (await acceptAs(Buffer.from('otro-token'), U3, 'gomez@mail.test')) ?? 'NULL (rechazado)');
  await rec('15. aceptar con token correcto pero mail verificado distinto', (await acceptAs(tok, U3, 'otro@mail.test')) ?? 'NULL (rechazado)');
  await c.query('SAVEPOINT x');
  await rec('16. aceptar correcto (mail coincide)', ((await as('proto_staff', C1, U3, async () => (await c.query('SELECT proto.accept_invitation($1,$2,$3) r', [tok, U3, 'GOMEZ@mail.test'])).rows[0].r)) ?? 'NULL') .toString().length > 30 ? 'vínculo creado' : 'NO creó');
  await c.query('ROLLBACK TO x');
  await c.query('SAVEPOINT y');
  await c.query('SELECT proto.accept_invitation($1,$2,$3)', [tok, U3, 'gomez@mail.test']);
  await rec('17. reusar el mismo token (segundo uso)', (await acceptAs(tok, U2, 'gomez@mail.test')) ?? 'NULL (rechazado)');
  await c.query('ROLLBACK TO y');
  await c.query('DELETE FROM proto.person_invitations'); await inv('gomez@mail.test', '1 day');
  await c.query("UPDATE proto.person_invitations SET expires_at = now() - interval '1 minute'");
  await rec('18. token vencido', (await acceptAs(tok, U3, 'gomez@mail.test')) ?? 'NULL (rechazado)');
  await rec('19. socio ejecuta accept_invitation directo (rol member)', await as('proto_member', C1, U3, () => c.query('SELECT proto.accept_invitation($1,$2,$3)', [tok, U3, 'gomez@mail.test'])));
  await c.query('ROLLBACK'); await c.query('DROP ROLE IF EXISTS proto_member'); await c.query('DROP ROLE IF EXISTS proto_staff');
  console.log(out.join('\n')); await c.end();
})().catch((e) => { console.error('FALLÓ', e); process.exit(1); });
