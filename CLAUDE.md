# MiClub — contexto del proyecto

SaaS liviano para que clubes gestionen su padrón de socios y **cobren las cuotas**
(Argentina, Mercado Pago). Multi-club desde el día uno.

Es además el **Trabajo Práctico Integrador** de *Ingeniería de Software en la Nube*
(UTN FRLP, 2026), en equipo de 3–4 integrantes. Los requisitos académicos y el
cronograma están en el [doc 10](docs/10-entrega-academica.md); no son opcionales y
condicionan el alcance.

**Estado: Fase 1 — MVP implementado, sin validar con un club.** El recorrido del
[doc 03](docs/03-mvp.md) funciona de punta a punta en local y en los tests. Falta probarlo
contra Mercado Pago y Claude reales, desplegarlo y usarlo con un padrón real. El detalle de
qué está cumplido y qué no está en los criterios de aceptación del doc 03.

Decidido hasta ahora:

- **D1 ✅ (2026-08-25):** la plata cae en la **cuenta de Mercado Pago de cada club**,
  conectada por OAuth. No custodiamos fondos de terceros. Ver [doc 04](docs/04-pagos-y-mercadopago.md).
- **D3 🟠 en curso:** hay contactos de clubes, ninguno confirmado. Guion en el [doc 08](docs/08-descubrimiento-club.md).
- **D6 🔄 revisado (2026-12-26):** stack **React + Vite + Node/Express + Prisma +
  PostgreSQL** (`frontend/` + `backend/`, modular monolith). El desarrollo es **local** y el
  destino en la nube es **Azure** ([ADR 0001](docs/architecture/adr/0001-nube-demo-y-produccion.md)).
  **No se usan Vercel, Render ni Supabase.** Reemplaza la nota del 2026-09-18, que mantenía ese
  hosting. El login es **propio** (Better Auth dentro de la API, [ADR 0002](docs/architecture/adr/0002-autenticacion.md)),
  y todo corre en local con `docker compose up --build`.
  Trazabilidad en [AI-DECISIONS.md](AI-DECISIONS.md) (AID-006 y AID-034).
- **D12 ✅ (2026-08-25):** la IA del producto son el **importador inteligente de
  padrón** y la **conciliación semántica de pagos**. Ver [doc 09](docs/09-ia-en-el-producto.md).

## Mapa de documentos

| Doc | Para qué sirve |
|---|---|
| [docs/01-vision-y-negocio.md](docs/01-vision-y-negocio.md) | Problema, usuarios, propuesta de valor, modelo de negocio |
| [docs/02-glosario-y-dominio.md](docs/02-glosario-y-dominio.md) | Vocabulario y modelo de datos. **Leer antes de tocar el schema** |
| [docs/03-mvp.md](docs/03-mvp.md) | Alcance cerrado del MVP: qué entra, qué no, criterios de aceptación |
| [docs/04-pagos-y-mercadopago.md](docs/04-pagos-y-mercadopago.md) | La decisión más cara del proyecto: cómo fluye la plata |
| [docs/05-arquitectura.md](docs/05-arquitectura.md) | Multi-tenancy, stack, seguridad, jobs |
| [docs/06-decisiones-abiertas.md](docs/06-decisiones-abiertas.md) | Preguntas sin responder que bloquean o condicionan |
| [docs/07-roadmap.md](docs/07-roadmap.md) | Fases y orden de construcción |
| [docs/08-descubrimiento-club.md](docs/08-descubrimiento-club.md) | Guion de entrevista para hablar con clubes candidatos |
| [docs/09-ia-en-el-producto.md](docs/09-ia-en-el-producto.md) | La IA **dentro del producto**: qué hace, cómo se integra, cómo degrada |
| [docs/10-entrega-academica.md](docs/10-entrega-academica.md) | Requisitos del TPI: hitos, Git, PRs, kanban, CI/CD, defensa |
| [docs/11-migracion-cloud.md](docs/11-migracion-cloud.md) | Qué implica pasar a Google Cloud o Azure desde el estado actual |
| [docs/15-roadmap-a-produccion.md](docs/15-roadmap-a-produccion.md) | Roadmap de hoy a producción en nube: fases, hitos y hallazgos de las revisiones |
| [docs/16-design-system.md](docs/16-design-system.md) | Design system del frontend: tokens, componentes, reglas de uso y accesibilidad |
| [docs/17-revision-cobros.md](docs/17-revision-cobros.md) | Hallazgos de pagos, importación y seguridad, pruebas de regresión y plan de corrección |
| [ONE-PAGER.md](ONE-PAGER.md) | Entregable de la Clase 1 |
| [docs/architecture/01-cloud-checkpoint-01.md](docs/architecture/01-cloud-checkpoint-01.md) | Propuesta cloud del checkpoint 01, estado real y requisitos de entrega |
| [AI-DECISIONS.md](AI-DECISIONS.md) | Log de auditoría del uso de IA **para desarrollar**. Obligatorio |

## Reglas no negociables

Aplican a todo el código, sin excepción. Si algo las contradice, es un bug.

1. **La plata es un ledger, no un campo.** No existe `socio.saldo` mutable.
   El saldo se *deriva* de `cargos` − `aplicaciones_pago`. Los registros de dinero
   son inmutables: se corrigen con contraasientos, nunca con `UPDATE`.
   Un tesorero que ve un número cambiar sin explicación deja de usar el producto.
2. **Montos en enteros (centavos), nunca float.** Columna `bigint`, moneda explícita (`ARS`).
3. **Todo query lleva tenant (`organization_id`).** No hay lectura ni escritura sin tenant.
   El aislamiento se garantiza en la base (RLS), no en el código de aplicación.
   En el backend, toda query de negocio pasa por `withTenant`
   (`backend/src/infrastructure/database/tenant.ts`), y toda tabla nueva con datos de
   un club lleva su política RLS y un caso en el test de aislamiento.
4. **Los webhooks son no confiables.** Llegan duplicados, desordenados o nunca.
   Todo handler es idempotente y existe un job de reconciliación que consulta a MP
   como fuente de verdad.
5. **El estado "al día / moroso" es derivado.** Se calcula, se cachea, se recalcula.
   Nunca se edita a mano.
6. **Nada se borra.** Bajas lógicas y auditoría (`quién`, `cuándo`, `qué`) en
   socios, cargos, pagos y configuración de precios.
7. **Fechas y períodos con zona horaria explícita** (`America/Argentina/Buenos_Aires`).
   Un cierre de período corrido un día arruina la cobranza del mes.
8. **La IA propone, el humano confirma.** Ningún socio entra al padrón y ningún peso
   se aplica al ledger por decisión autónoma de un modelo. Y la IA nunca es punto
   único de falla: si falla, el flujo manual sigue disponible.

## Convenciones

- El código (modelos, tablas, módulos) se nombra **en inglés**, siguiendo los módulos
  de `backend/src/modules/` (`organizations`, `memberships`, `people`, `finance`…).
  El tenant es `Organization` (un club). La documentación y los mensajes al usuario
  siguen en español; el glosario del [doc 02](docs/02-glosario-y-dominio.md) es el
  vocabulario de negocio.
- Documentos numerados; si se agrega uno nuevo, se agrega también a esta tabla.
- **Commits en Conventional Commits**, con el módulo como scope:
  `feat(memberships):`, `fix(finance):`, `ci(backend):`. Detalle en el [doc 10](docs/10-entrega-academica.md).
- Si un asistente de IA participó en una decisión de diseño o en código que llega a
  `main`, se agrega una entrada en [AI-DECISIONS.md](AI-DECISIONS.md).

## Revisión de los PR

**Quien implementa no revisa.** El código lo escribe un agente de Claude y lo revisa **Codex**:

```bash
scripts/codex-review.sh <rama o SHA> [archivo con el foco]
```

Corre en solo lectura sobre una copia aparte e imprime el informe; tarda entre 7 y 25 minutos. Necesita Codex CLI con la
sesión iniciada. El modelo se cambia con `CODEX_MODEL`.

1. **Pedir la revisión** con el PR terminado y el CI en verde. En el foco van las decisiones ya tomadas y lo que se
   corrigió desde la vuelta anterior.
2. **Verificar cada hallazgo en el código** antes de corregirlo. Lo que se descarta se anota con su motivo.
3. **Corregir los bloqueantes con una prueba** que falle sin el arreglo, y volver a revisar lo que cambió.
4. **Segunda revisión de Claude, ejecutando los casos,** si el cambio toca plata, datos personales o ingreso. Codex solo
   lee: no corre pruebas.
5. **Integrar a `development`** sin bloqueantes y con el CI en verde sobre ese mismo commit. `main` solo con el visto
   bueno del dueño.

Codex no publica en GitHub. Esta revisión no reemplaza la de otra persona del equipo que pide el
[doc 10](docs/10-entrega-academica.md).
