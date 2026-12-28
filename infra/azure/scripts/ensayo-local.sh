#!/usr/bin/env bash
# Ensayo sin Azure: corre en Docker la misma secuencia que apps.bicep contra un PostgreSQL 16 cuyo
# admin NO es superusuario (como en Azure), dos veces, y después levanta nginx + API en la misma
# red, igual que la réplica de Container Apps. Solo toca contenedores propios (miclub-ensayo-*).
#
#   bash infra/azure/scripts/ensayo-local.sh
#
# La base exige TLS con un certificado de una autoridad propia de juguete y los clientes lo
# verifican con los mismos parámetros que en Azure (allá, contra las autoridades del sistema).
# No prueba nada propio de Azure (identidades, Key Vault, roles, ingress, firewall).
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash en Windows
cd "$(dirname "$0")/../../.."

P="miclub-ensayo-$$"
NET="$P-net"
cleanup() {
  docker rm -f "$P-web" "$P-api" "$P-db" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume rm "$P-tls" >/dev/null 2>&1 || true
  docker image rm "$P/api" "$P/migrate" "$P/web" "$P/db-admin" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() { echo "FALLA: $*" >&2; exit 1; }
random() { openssl rand -hex "${1:-24}"; }

echo "== Imágenes"
docker build -q -t "$P/api" backend >/dev/null
docker build -q -t "$P/migrate" --target tools backend >/dev/null
docker build -q -t "$P/web" frontend >/dev/null
docker build -q -t "$P/db-admin" -f infra/azure/db/Dockerfile . >/dev/null

SUPER="$(random)"; ADMIN="Mc-$(random)"; OWNER="Mc-$(random)"; RUNTIME="Mc-$(random)"; AUTHPW="Mc-$(random)"
DEMO="Mc-$(random 8)"
SECRET="$(random 48)"
KEY="$(openssl rand -base64 32 | tr -d '\n')"
PUBLIC_URL="https://miclub-ensayo.invalid"

echo "== PostgreSQL 16 con los límites de B1ms (35 conexiones de usuario)"
docker network create "$NET" >/dev/null
docker volume create "$P-tls" >/dev/null
docker run --rm -e HOST="$P-db" -v "$P-tls:/tls" postgres:16 bash -ec '
  cd /tls
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=ensayo-ca" -keyout ca.key -out ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$HOST" -keyout server.key -out server.csr 2>/dev/null
  printf "subjectAltName=DNS:%s" "$HOST" > san
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile san -out server.crt 2>/dev/null
  # Sin conexiones sin TLS (require_secure_transport en Azure).
  printf "local all all trust\nhostssl all all all scram-sha-256\n" > pg_hba.conf
  chown postgres server.key && chmod 600 server.key && chmod 644 ca.crt server.crt pg_hba.conf'
docker run -d --name "$P-db" --network "$NET" -e POSTGRES_PASSWORD="$SUPER" -v "$P-tls:/tls:ro" postgres:16 \
  -c timezone=UTC -c max_connections=38 -c superuser_reserved_connections=3 -c ssl=on \
  -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key -c hba_file=/tls/pg_hba.conf >/dev/null
for i in $(seq 1 60); do
  docker exec "$P-db" pg_isready -q -h 127.0.0.1 && break
  [ "$i" = 60 ] && fail "la base no arrancó"; sleep 1
done
# Imita al admin de Azure: sin superusuario, miembro de azure_pg_admin, que es dueño de public.
docker exec -i "$P-db" psql -q -U postgres -v ON_ERROR_STOP=1 -v admin_password="$ADMIN" <<'SQL'
CREATE ROLE azure_pg_admin NOLOGIN;
CREATE ROLE miclubadmin LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD :'admin_password';
GRANT azure_pg_admin TO miclubadmin;
\connect template1
ALTER SCHEMA public OWNER TO azure_pg_admin;
SQL

url() { echo "postgresql://$1:$2@$P-db:5432/miclub?sslmode=${3:-verify-full}"; }
# Cómo confía cada cliente en la autoridad de juguete (en Azure no hace falta: está en el sistema).
psql_tls=(-v "$P-tls:/tls:ro" -e PGSSLMODE=verify-full -e PGSSLROOTCERT=system -e SSL_CERT_FILE=/tls/ca.crt)
node_tls=(-v "$P-tls:/tls:ro" -e NODE_EXTRA_CA_CERTS=/tls/ca.crt)
prisma_tls=(-v "$P-tls:/tls:ro" -e SSL_CERT_FILE=/tls/ca.crt)
demo_env=(-e NODE_ENV=staging -e MAIL_TRANSPORT=outbox -e PAYMENTS_PROVIDER=fake -e TZ=UTC -e AI_PROVIDER=off
  -e AUTH_BASE_URL="$PUBLIC_URL" -e FRONTEND_URL="$PUBLIC_URL" -e CORS_ORIGIN="$PUBLIC_URL")
db_urls=(-e RUNTIME_DATABASE_URL="$(url miclub_runtime "$RUNTIME")" -e AUTH_DATABASE_URL="$(url miclub_auth "$AUTHPW")"
  -e APP_ENCRYPTION_KEY="$KEY")

db_job() {
  docker run --rm --network "$NET" "${psql_tls[@]}" -e PGHOST="$P-db" -e PGDATABASE=postgres -e PGUSER=miclubadmin \
    -e PGPASSWORD="$ADMIN" -e OWNER_PASSWORD="$OWNER" "$P/db-admin" \
    bash -ec 'psql -q -v ON_ERROR_STOP=1 -v owner_password="$OWNER_PASSWORD" -f /sql/admin.sql >/dev/null'
  docker run --rm --network "$NET" "${prisma_tls[@]}" \
    -e DATABASE_URL="$(url miclub_owner "$OWNER" 'require&sslaccept=strict')" "$P/migrate" \
    npx prisma migrate deploy | tail -3
  docker run --rm --network "$NET" "${psql_tls[@]}" -e PGHOST="$P-db" -e PGDATABASE=miclub -e PGUSER=miclub_owner \
    -e PGPASSWORD="$OWNER" -e RUNTIME_PASSWORD="$RUNTIME" -e AUTH_PASSWORD="$AUTHPW" "$P/db-admin" \
    bash -ec 'psql -q -v ON_ERROR_STOP=1 -v runtime_password="$RUNTIME_PASSWORD" -v auth_password="$AUTH_PASSWORD" -f /sql/db-roles.sql -f /sql/limits.sql >/dev/null'
  docker run --rm --network "$NET" "${node_tls[@]}" "${demo_env[@]}" "${db_urls[@]}" -e BETTER_AUTH_SECRET="$SECRET" \
    -e DEMO_PASSWORD="$DEMO" -e DB_POOL_RUNTIME_MAX=4 -e DB_POOL_AUTH_MAX=2 -e SEED_LARGE=0 \
    "$P/api" node dist/seed/demo.js
}

echo "== Trabajo de base de datos (primera vez)"; db_job
echo "== Trabajo de base de datos (repetido: debe ser idempotente)"; db_job

echo "== El certificado se verifica de verdad (sin la autoridad, nadie conecta)"
docker run --rm --network "$NET" -e DATABASE_URL="$(url miclub_owner "$OWNER" 'require&sslaccept=strict')" "$P/migrate" \
  npx prisma migrate status >/dev/null 2>&1 && fail "Prisma conectó sin poder verificar el certificado"
docker run --rm --network "$NET" -e PGHOST="$P-db" -e PGDATABASE=miclub -e PGUSER=miclub_owner -e PGPASSWORD="$OWNER" \
  -e PGSSLMODE=verify-full -e PGSSLROOTCERT=system "$P/db-admin" psql -Atc 'select 1' >/dev/null 2>&1 \
  && fail "psql conectó sin poder verificar el certificado"
docker run --rm --network "$NET" -e URL="$(url miclub_runtime "$RUNTIME")" "$P/api" node -e \
  "const {Client}=require('pg');const c=new Client({connectionString:process.env.URL});c.connect().then(()=>process.exit(0),()=>process.exit(1))" \
  2>/dev/null && fail "node-postgres conectó sin poder verificar el certificado"
echo "   Prisma, psql y node-postgres rechazan un certificado que no pueden verificar"

sql() { docker exec "$P-db" psql -U postgres -d miclub -Atc "$1"; }
[ "$(sql "SELECT bool_or(rolsuper OR rolbypassrls) FROM pg_roles WHERE rolname LIKE 'miclub%'")" = "f" ] \
  || fail "algún rol de MiClub es superusuario o saltea RLS"
[ "$(sql "SELECT count(DISTINCT tableowner) || ' ' || min(tableowner) FROM pg_tables WHERE schemaname IN ('public','auth')")" = "1 miclub_owner" ] \
  || fail "hay tablas cuyo dueño no es miclub_owner"
echo "   dueño de las tablas sin SUPERUSER ni BYPASSRLS"
[ "$(sql "SELECT string_agg(rolname || '=' || rolconnlimit, ' ' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('miclub_auth','miclub_owner','miclub_runtime')")" \
  = "miclub_auth=9 miclub_owner=3 miclub_runtime=22" ] || fail "faltan los límites de conexiones por rol"
echo "   límites de conexiones por rol"

echo "== API + nginx en la misma red (como la réplica)"
docker run -d --name "$P-api" --network "$NET" -p 127.0.0.1::80 "${node_tls[@]}" "${demo_env[@]}" "${db_urls[@]}" \
  -e PORT=3000 -e TRUST_PROXY=2 -e DB_POOL_RUNTIME_MAX=6 -e DB_POOL_MEMBER_MAX=2 -e DB_POOL_AUTH_MAX=3 \
  -e AUTH_TWO_FACTOR_ENABLED=false -e DATABASE_URL="$(url miclub_runtime "$RUNTIME")" \
  -e BETTER_AUTH_SECRET="$SECRET" "$P/api" >/dev/null
docker run -d --name "$P-web" --network "container:$P-api" -e API_UPSTREAM_URL=http://127.0.0.1:3000 "$P/web" >/dev/null
WEB="http://$(docker port "$P-api" 80/tcp | head -1)"
for i in $(seq 1 60); do
  curl -fsS "$WEB/api/ready" >/dev/null 2>&1 && break
  [ "$i" = 60 ] && { docker logs "$P-api" >&2; fail "/api/ready no respondió"; }; sleep 1
done

headers="$(curl -fsSI "$WEB/")"
for h in "Content-Security-Policy: default-src 'self'; script-src 'self'" "Strict-Transport-Security" \
         "X-Content-Type-Options: nosniff" "X-Frame-Options: DENY" "Referrer-Policy: no-referrer" "Permissions-Policy"; do
  grep -qiF "$h" <<<"$headers" || fail "falta el encabezado $h"
done
echo "   encabezados y CSP presentes"
grep -q '"demo":true' <<<"$(curl -fsS "$WEB/api/health")" || fail "/api/health no avisa que es la demo (franja)"
echo "   el servidor avisa el modo demo"

login="$(curl -sS -i -X POST "$WEB/api/auth/sign-in/email" -H "Origin: $PUBLIC_URL" \
  -H 'Content-Type: application/json' -d "{\"email\":\"dueno.alerces@demo.miclub.test\",\"password\":\"$DEMO\"}")"
grep -q '^HTTP/1.1 200' <<<"$login" || fail "no se pudo ingresar: $(head -1 <<<"$login")"
cookie_line="$(grep -i '^set-cookie:.*session_token' <<<"$login")" || fail "no llegó la cookie de sesión"
grep -qi 'HttpOnly' <<<"$cookie_line" || fail "la cookie no es HttpOnly"
grep -qi '; Secure' <<<"$cookie_line" || fail "la cookie no es Secure"
echo "   ingreso de la demo con cookie HttpOnly y Secure"

# Lo mismo que la guía pide probar con dos redes: el límite por IP no se comparte (TRUST_PROXY=2).
# Acá curl hace de ingress y pone la IP del visitante en X-Forwarded-For.
reset() { # ip, número
  curl -sS -w '\n%{http_code}' -X POST "$WEB/api/auth/request-password-reset" -H "Origin: $PUBLIC_URL" \
    -H "X-Forwarded-For: $1" -H 'Content-Type: application/json' \
    -d "{\"email\":\"nadie$2@demo.miclub.test\",\"redirectTo\":\"$PUBLIC_URL/restablecer\"}" 2>/dev/null | tail -1
}
for i in 1 2 3 4 5; do reset 203.0.113.1 "$i" >/dev/null; done
[ "$(reset 203.0.113.1 6)" = "429" ] || fail "el límite por IP no cortó al sexto pedido"
[ "$(reset 203.0.113.2 7)" = "200" ] || fail "dos visitantes comparten el límite por IP (revisar TRUST_PROXY)"
echo "   dos IP de visitante no comparten el límite de intentos"

echo "== Reconciliación programada (dist/jobs.js)"
docker run --rm --network "$NET" "${node_tls[@]}" "${demo_env[@]}" "${db_urls[@]}" -e DB_POOL_JOBS_MAX=2 "$P/api" node dist/jobs.js

echo "== Conexiones en uso: $(sql 'SELECT count(*) FROM pg_stat_activity WHERE usename IS NOT NULL') de 35"
echo "ENSAYO OK"
