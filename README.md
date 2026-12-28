# MiClub

SaaS de gestión de socios y cobranza de cuotas para clubes. Argentina, Mercado Pago,
multi-tenant desde el día uno.

> **Estado: MVP implementado, sin validar con un club real.** Falta probarlo contra Mercado
> Pago y Claude reales y desplegarlo: ver los criterios del [doc 03](docs/03-mvp.md) y la
> puesta en marcha en [`infra/`](infra/README.md).

## El problema

Un club de barrio con 300 a 2000 socios cobra la cuota con un Excel, mensajes de
WhatsApp uno por uno y transferencias sin referencia. El resultado es siempre el
mismo: morosidad alta que nadie mide, cobranza tardía, y todo el conocimiento en la
cabeza de una sola persona.

El dolor no es "no tener un sistema de socios". El dolor es **plata que no entra**.
Eso define todo el producto: cada feature se justifica por su impacto en cobrabilidad.

## Qué hace

- **Padrón vivo** con estado de deuda derivado de un ledger auditable, no anotado a mano
- **Link de pago** por Mercado Pago, sin login ni app para el socio
- **Emisión mensual** idempotente de cuotas, con grupos familiares como unidad de cobro
- **Pagos manuales** (efectivo y transferencia) como ciudadanos de primera clase
- **Importador inteligente** que lee el Excel del club tal como está
- **Conciliación semántica** de transferencias sin referencia

## Diferenciador con IA

Dos funciones, ninguna decorativa. Ambas atacan fricciones documentadas que hoy hacen
fracasar la adopción:

| Función | Qué resuelve |
|---|---|
| **Importador inteligente de padrón** | Un LLM interpreta el Excel real —columnas arbitrarias, nombre y apellido en una celda, DNI mal tipeado, categorías con typos— y propone mapeo, normalización y grupos familiares. Convierte 2 horas de carga manual en 5 minutos |
| **Conciliación semántica de pagos** | Ante una transferencia que dice `TRANSF JUAN P` por $15.000, propone a qué socio corresponde, con score y justificación |

En ambos casos **la IA propone y una persona confirma**. Y si el proveedor de IA falla,
el flujo manual sigue disponible: la IA nunca es punto único de falla.

Detalle en [docs/09-ia-en-el-producto.md](docs/09-ia-en-el-producto.md).

## Stack

| Componente | Elección |
|---|---|
| Frontend | React + Vite + TypeScript (SPA) |
| Backend / API | Node.js + Express + TypeScript, en contenedor (`backend/Dockerfile`) |
| Persistencia | **PostgreSQL 16** con Row Level Security |
| Auth | **Propia**: Better Auth dentro de la API (JWT ES256 de 5 minutos), tablas en el esquema `auth` ([ADR 0002](docs/architecture/adr/0002-autenticacion.md)) |
| Nube (destino) | **Azure** ([ADR 0001](docs/architecture/adr/0001-nube-demo-y-produccion.md)). No se usan Vercel, Render ni Supabase |
| Jobs | Cola en Postgres + worker en el proceso de la API, y reconciliación programada (servicio `jobs`) |
| IA | Claude o DeepSeek, a elección, con salida estructurada. Apagada sin clave |
| Pagos | Mercado Pago en modo marketplace (OAuth) |

El desarrollo es local y el destino es Azure (ADR 0001). La propuesta del checkpoint 01
([docs/architecture/01-cloud-checkpoint-01.md](docs/architecture/01-cloud-checkpoint-01.md)) quedó
reemplazada por el ADR. Qué hay de infraestructura en el repo: [`infra/README.md`](infra/README.md).
Contexto histórico del stack original en [docs/05-arquitectura.md](docs/05-arquitectura.md).

## Correrlo en local

Hace falta **Docker** (Compose v2). Nada más: no hay ningún servicio externo.

```bash
npm run local:init               # una vez: crea .env con contraseñas y claves ALEATORIAS y muestra la de la demo
docker compose up --build        # primera vez: unos minutos
```

El repo no guarda ninguna contraseña ni clave fija: `npm run local:init` (Node, sin dependencias; Windows, macOS y Linux) genera un
`.env` ignorado por git, y el compose **se niega a arrancar** con un mensaje claro si falta alguno de sus valores. Para regenerarlo:
`npm run local:init -- --force` y `docker compose down -v`.

Levanta Postgres 16 (en UTC, con volumen persistente), aplica las migraciones, crea el dueño de las tablas y los
roles de la API (**sin `BYPASSRLS`**), carga datos de demostración inventados y arranca la API y el frontend:

| Qué | Dirección |
|---|---|
| App (frontend) | http://localhost:5180 |
| API | http://localhost:3100 (`/health`). La web la llama por su mismo origen (`/api`, nginx reenvía): la sesión es una cookie `HttpOnly` y solo anda entrando por la app |
| Postgres | `localhost:55432` (usuario `postgres`, contraseña `POSTGRES_PASSWORD` de tu `.env`) |

Si alguno de esos puertos está ocupado, se cambia sin tocar el compose: `WEB_PORT=5181 API_PORT=3101 DB_PORT=55433 docker compose up --build`
(o en el mismo `.env`; ver [`.env.docker.example`](.env.docker.example)). Para tener dos copias a la vez, además `COMPOSE_PROJECT_NAME=otro`.
Para empezar de cero: `docker compose down -v`.

**Usuarios de demostración** (todos con la contraseña `DEMO_PASSWORD` de tu `.env`, que `npm run local:init` muestra en pantalla; datos 100 % inventados):

| Usuario | Qué es |
|---|---|
| `dueno.alerces@demo.miclub.test` | Dueña del Club Atlético Los Alerces (~40 socios) |
| `tesoreria.alerces@demo.miclub.test` | Tesorero de Los Alerces (permisos de la plantilla «Tesorero»), y además socio del mismo club |
| `cobrador.alerces@demo.miclub.test` | Cobrador de Los Alerces: ve el padrón y las deudas, carga pagos y avisa a deudores; no emite cuotas ni concilia |
| `dueno.lagoazul@demo.miclub.test` | Dueño del Club Náutico Lago Azul |
| `familia.ibarra@demo.miclub.test` | Socia titular de la familia Ibarra (ella y dos hijos): debe cuotas, con una pagada, una en parte y una vencida |
| `socio.doble@demo.miclub.test` | Socio de **los dos clubes** (con deuda en Los Alerces, al día en Lago Azul) |

El seed es idempotente (correrlo otra vez no duplica nada) y **se niega a correr con `NODE_ENV=production`** o sin `DEMO_PASSWORD`.
El cobro es **simulado** (`PAYMENTS_PROVIDER=fake`): "Pagar" abre una página que explica que es un simulador y no registra ningún pago.
Los links de invitación y de recuperación de contraseña no se mandan por mail: con `MAIL_TRANSPORT=outbox` se **ven y se copian en la app**
(quien invita los ve al crear la invitación; el de recuperación queda en la tabla `auth.email_outbox`).

Sin compose, a mano (Node 22 y un PostgreSQL 16 en UTC): crear un dueño con `CREATEROLE`, correr `npx prisma migrate deploy` en `backend/`,
después `backend/scripts/db-roles.sql` con `psql -v runtime_password=… -v auth_password=…`, y completar el `.env` desde `backend/.env.example`
(`npm run dev`; el seed es `npm run build && npm run seed`). Exportá `NODE_ENV=development` y `MAIL_TRANSPORT=outbox`: sin `NODE_ENV` la API se comporta
como producción (y se niega a arrancar con el secreto de desarrollo), y sin `MAIL_TRANSPORT=outbox` explícito no sale ningún mail ni link de invitación.

Sin credenciales de Mercado Pago o de Claude, esas funciones quedan apagadas y el resto anda.

**Pruebas.** `npm test` en `backend/` y `frontend/`; `npm run test:integration` en `backend/` con `DATABASE_URL`, `RUNTIME_DATABASE_URL` y
`AUTH_DATABASE_URL` apuntando a una base **descartable** (la limpian; los roles salen de `db-roles.sql`). El recorrido en el navegador a 390 px
(`e2e/`) corre contra el compose levantado (lee `DEMO_PASSWORD` del entorno o del `.env` de la raíz): `cd e2e && npm ci && npx playwright install chromium && E2E_WEB_URL=http://localhost:5180 npm test`.

## Documentación

Empezar por [CLAUDE.md](CLAUDE.md): contexto del proyecto y **reglas no negociables**.

| Doc | Para qué sirve |
|---|---|
| [01 · Visión y negocio](docs/01-vision-y-negocio.md) | Problema, usuarios, propuesta de valor, modelo de negocio |
| [02 · Glosario y dominio](docs/02-glosario-y-dominio.md) | Vocabulario y modelo de datos. **Leer antes de tocar el schema** |
| [03 · MVP](docs/03-mvp.md) | Alcance cerrado: qué entra, qué no, criterios de aceptación |
| [04 · Pagos y Mercado Pago](docs/04-pagos-y-mercadopago.md) | La decisión más cara del proyecto: cómo fluye la plata |
| [05 · Arquitectura](docs/05-arquitectura.md) | Multi-tenancy, stack justificado, diseño cloud-native, seguridad |
| [Arquitectura cloud · CP1](docs/architecture/01-cloud-checkpoint-01.md) | Propuesta histórica del checkpoint 01 (reemplazada por el ADR 0001) |
| [Infraestructura](infra/README.md) | Desarrollo local, destino Azure y qué infraestructura hay en el repo |
| [06 · Decisiones abiertas](docs/06-decisiones-abiertas.md) | Qué está decidido, qué no, y qué bloquea |
| [07 · Roadmap](docs/07-roadmap.md) | Fases y orden de construcción |
| [08 · Descubrimiento](docs/08-descubrimiento-club.md) | Guion de entrevista para hablar con clubes |
| [09 · IA en el producto](docs/09-ia-en-el-producto.md) | Diseño de las funciones asistidas por IA |
| [10 · Entrega académica](docs/10-entrega-academica.md) | Requisitos del TPI, hitos y estándares de ingeniería |
| [11 · Migración a otra nube](docs/11-migracion-cloud.md) | Análisis previo de pasar a Google Cloud o Azure (histórico) |
| [12 · Estrategia de testing](docs/12-estrategia-testing.md) | Propuesta de pruebas (partes históricas, marcadas) |
| [14 · Muestra](docs/14-propuestas-y-muestra.md) | Guion, plan B y preguntas probables |
| [15 · Roadmap a producción](docs/15-roadmap-a-produccion.md) | Qué falta para salir |
| [Legal](docs/legal/README.md) | Borradores de privacidad y términos, sin revisión legal |

## Reglas no negociables

Resumidas; completas en [CLAUDE.md](CLAUDE.md). Si algo las contradice, es un bug.

1. **La plata es un ledger, no un campo.** No existe `socio.saldo` mutable
2. **Montos en enteros** (centavos), nunca float
3. **Todo query lleva `organization_id`.** El aislamiento se garantiza en la base, con RLS
4. **Los webhooks son no confiables.** Handlers idempotentes + reconciliación
5. **El estado "al día / moroso" es derivado.** Se calcula, nunca se edita
6. **Nada se borra.** Bajas lógicas y auditoría
7. **Fechas con zona horaria explícita** (`America/Argentina/Buenos_Aires`)
8. **La IA propone, el humano confirma**

## Contexto académico

Trabajo Práctico Integrador de *Ingeniería de Software en la Nube* — UTN FRLP,
Departamento de Ingeniería en Sistemas de Información, ciclo lectivo 2026.

Fechas originales de la cátedra. Las de 2026 ya pasaron: ver el estado en el [doc 10](docs/10-entrega-academica.md).

| Hito | Fecha | Entregable |
|---|---|---|
| Clase 1 | 24/08/2026 | [One-Pager](ONE-PAGER.md) ✅ |
| Checkpoint 1 | 28/09/2026 | Arquitectura, infraestructura y repo con actividad |
| Checkpoint 2 | 09/11/2026 | Demo funcional desplegada |
| Defensa final | 30/11/2026 | MVP en producción |

## Cómo contribuir

- **Conventional Commits**, con el módulo del código como scope:
  `feat(memberships):`, `fix(finance):`, `ci(backend):`
- **Nadie mergea su propio PR.** Revisión cruzada obligatoria
- **Límite de WIP:** una tarea en curso por persona
- Si un asistente de IA participó en una decisión de diseño o en código que llega a
  `main`, se agrega una entrada en [AI-DECISIONS.md](AI-DECISIONS.md)

Detalle completo en [docs/10-entrega-academica.md](docs/10-entrega-academica.md).
