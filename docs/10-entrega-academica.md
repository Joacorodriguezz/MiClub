# 10 — Entrega académica (TPI)

Requisitos del Trabajo Práctico Integrador de *Ingeniería de Software en la Nube*
(UTN FRLP, 2026) y cómo los cumple este repositorio.

Este documento existe porque el TPI evalúa explícitamente **el cómo**, no solo el qué:
historial de Git, revisiones cruzadas, gestión del tablero, observabilidad y auditoría
del uso de IA.

## Mapeo requisito → dónde se cumple

| Requisito del TPI | Dónde |
|---|---|
| MVP bajo modelo SaaS | [03-mvp.md](03-mvp.md) |
| Arquitectura cloud-native (elasticidad, desacoplamiento, alta disponibilidad) | [05-arquitectura.md](05-arquitectura.md) |
| Servicios gestionados, con justificación | [05-arquitectura.md](05-arquitectura.md) y [ONE-PAGER.md](../ONE-PAGER.md) |
| **IA como diferenciador de negocio (mandatoria)** | [09-ia-en-el-producto.md](09-ia-en-el-producto.md) |
| **`AI-DECISIONS.md` en la raíz** | [../AI-DECISIONS.md](../AI-DECISIONS.md) |
| Libertad tecnológica justificada (trade-offs evaluados) | [05-arquitectura.md](05-arquitectura.md), sección Stack |
| Conventional Commits | Este doc, sección Git |
| Pull Requests cruzados | Este doc, sección PRs |
| Kanban con límites de WIP | Este doc, sección Tablero |
| Observabilidad | [05-arquitectura.md](05-arquitectura.md) y [09-ia-en-el-producto.md](09-ia-en-el-producto.md) |
| CI/CD con GitHub Actions | Este doc, sección CI/CD |
| Justificación técnica de cada servicio cloud | [05-arquitectura.md](05-arquitectura.md) |

## Cronograma

| Hito | Fecha | Entregable | Estado |
|---|---|---|---|
| Clase 1 | 24/08/2026 | One-Pager | ✅ [ONE-PAGER.md](../ONE-PAGER.md) |
| Checkpoint 1 | 28/09/2026 | Definición de arquitectura, setup de infra, repo con actividad | ⬜ Fecha pasada; ver abajo |
| Checkpoint 2 | 09/11/2026 | Demo funcional desplegada, backend operativo, pruebas de integración | ⬜ Fecha pasada; sin despliegue |
| Defensa final | 30/11/2026 | MVP en producción, presentación en vivo | ⬜ Fecha pasada; sin producción |

El repo no registra cómo quedó cada hito ante la cátedra ni las fechas nuevas. Lo planificado es una
muestra en **febrero de 2027** ([doc 14](14-propuestas-y-muestra.md)); confirmar con la cátedra.

**Cómo leer las casillas (revisado el 2026-12-27).** Marcada = hay algo en el repo que lo prueba. Sin
marcar = no está hecho, o no se puede verificar desde el repo. **Nada está desplegado.**

### Checkpoint 1

- [ ] Diagrama de arquitectura cloud detallado y vigente. El del [checkpoint 01](architecture/01-cloud-checkpoint-01.md) es de la arquitectura anterior; el vigente, en [architecture/README](architecture/README.md), no está desplegado
- [ ] Ambiente de nube creado y conectado. Azure no está aprovisionado ([Bicep y guía](../infra/azure/README.md), PR #33)
- [x] Repositorio propio con actividad de los cuatro integrantes (`git shortlog -sn`). La distribución es muy despareja: la mayoría de los commits son de un integrante
- [x] Schema inicial migrado (`backend/prisma/migrations/`)
- [x] RLS con test de aislamiento en CI (`backend/src/infrastructure/database/tenant.integration.test.ts`, `backend/src/mvp.integration.test.ts`, `backend-ci.yml`; PR #7)
- [x] Pipeline de GitHub Actions en verde (corridas de `development`, PR #39)
- [ ] Tablero en uso. No se puede verificar desde el repo
- [x] [AI-DECISIONS.md](../AI-DECISIONS.md) con entradas. Muchas sin revisión humana (ver su índice)

### Checkpoint 2

- [x] Padrón: socios, cuentas familiares, categorías y precios (PR #17, #36)
- [ ] Importador (IA-1) sobre un Excel **real** de un club. Implementado y probado con datos inventados (PR #17, #35)
- [x] Períodos y emisión idempotente de cargos (PR #10, #23; `mvp.integration.test.ts`)
- [x] Ledger: cargos, pagos manuales, aplicación y saldo (PR #10, #23)
- [ ] OAuth y checkout en el **sandbox** de Mercado Pago. El código existe (PR #17); se probó solo con un proveedor simulado
- [x] Webhooks con firma, deduplicación y reconciliación, contra el proveedor simulado (PR #17; `mvp.integration.test.ts`)
- [x] Pruebas de integración del flujo de cobro, con proveedor simulado (`mvp.integration.test.ts`)
- [ ] Desplegado y accesible por URL

### Defensa final

- [ ] Conciliación semántica (IA-2) evaluada con un modelo real. Implementada (PR #17, #35); la comparación de modelos no se corrió (AID-036)
- [x] Deudores, libreta e inicio del club en la API (PR #39). La pantalla nueva está en el PR #40, sin mergear
- [ ] Observabilidad: hay logs estructurados (`infrastructure/logging/`) y Sentry opcional (PR #17 y anteriores); no hay métricas ni alertas
- [x] Endurecimiento: límite de intentos y de pedidos, manejo de errores y presupuesto de IA (PR #24, #37; `modules/ai/limits.ts`)
- [x] Datos de demostración (`backend/src/seed/demo.ts`) y [guion](14-propuestas-y-muestra.md)
- [ ] Guion ensayado
- [ ] Ensayo de defensa con preguntas cruzadas

## División de trabajo

El TPI audita **frecuencia, calidad y autoría de los commits** para evaluar
individualmente. La división por módulos con carpetas propias no es burocracia: es lo
que hace que el historial de Git sea legible como evidencia de contribución.

| Módulo | Alcance | Carpetas |
|---|---|---|
| **M1 · Plataforma** | Auth, clubes, roles, RLS, CI/CD, observabilidad, despliegue | `modules/{auth,organizations,memberships,audit}`, `shared/`, `http/`, `infrastructure/`, `.github/` |
| **M2 · Padrón** | Socios, cuentas, categorías, precios, importador **+ IA-1** | `modules/{people,sports,imports}`, `modules/ai` |
| **M3 · Cobranza** | Períodos, emisión, ledger, aplicación de pagos, **+ IA-2** | `modules/finance`, `modules/ai` |
| **M4 · Pagos** | OAuth de MP, checkout, webhooks, reconciliación | `modules/payments`, `infrastructure/payments/` |

Las carpetas son las de `backend/src/`; el frontend está en `frontend/src/`.

**Si son 3 integrantes:** M4 se reparte — OAuth y checkout van a M1, webhooks y
reconciliación a M3, que es donde vive el ledger.

Reglas de convivencia:

- Cada módulo tiene **un dueño**. Puede recibir ayuda, pero responde por él en la defensa.
- Cambios al esquema compartido (`shared/`, `prisma/`) requieren PR con dos revisores.
- **Todos deben poder defender la arquitectura completa**, no solo su módulo. Ver la
  sección de preparación al final.

## Git

**Conventional Commits, obligatorio.** El scope es el módulo del dominio:

```
feat(imports): importar padron desde CSV con mapeo asistido
fix(finance): evitar cargos duplicados al reemitir un periodo
refactor(payments): aislar el cliente de MP detras de la interfaz
test(organizations): agregar test de aislamiento multi-tenant
docs(ia): documentar el presupuesto de tokens por club
chore(ci): agregar typecheck al pipeline
```

Tipos: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`.

| ❌ Evitar | ✅ Preferir |
|---|---|
| `cambios` | `feat(people): agregar baja logica de socio` |
| `arreglos varios` | `fix(finance): corregir vencimiento con zona horaria` |
| `avance TP` | `feat(finance): aplicar pago a cargos mas antiguos primero` |
| Un commit de 40 archivos el 28/09 | Commits chicos, a lo largo de las 5 semanas |

El enunciado dice explícitamente que **no se aceptan "grandes commits" de último
momento**. Un historial con actividad concentrada en los días previos a cada
checkpoint es peor que uno con menos volumen pero sostenido.

Ramas: `tipo/modulo-descripcion-corta` → `feat/imports-importador-csv`.

## Pull Requests

**Nadie mergea su propio PR.** Revisión cruzada obligatoria: además de calidad, es el
mecanismo de conocimiento compartido que hace posible defender módulos ajenos.

> **Cómo se está cumpliendo (2026-12-27).** Los PR #1 a #16 tienen en general revisión o merge de otra
> persona. **Del #17 al #39 los mergeados los integró su propio autor sin revisión de otra persona** (algunos
> con revisión de un asistente de IA, anotada en AI-DECISIONS). Las ramas `main` y `development` no tienen
> protección. Hay que decirlo si la cátedra pregunta, y corregirlo antes de la defensa.

Plantilla sugerida (`.github/pull_request_template.md`):

```markdown
## Qué hace
<descripción en una o dos frases>

## Por qué
<problema que resuelve; link a la tarea del tablero>

## Cómo probarlo
<pasos concretos>

## Checklist
- [ ] Respeta las reglas no negociables del CLAUDE.md
- [ ] Todo query nuevo filtra por organization_id / pasa por RLS
- [ ] Montos manejados en enteros
- [ ] Tests agregados o actualizados
- [ ] Si hubo IA involucrada en el diseño, entrada en AI-DECISIONS.md
```

## Tablero

GitHub Projects con límites de Work In Progress:

| Columna | Límite |
|---|---|
| Backlog | — |
| Listo para tomar | — |
| **En curso** | **1 por persona** |
| **En revisión** | **3 en total** |
| Hecho | — |

El límite de "En curso" existe para evitar el patrón clásico: cuatro personas con
cinco tareas empezadas y ninguna terminada la semana del checkpoint. El de "En
revisión" fuerza a revisar los PRs de los demás antes de tomar trabajo nuevo.

## CI/CD

GitHub Actions (`.github/workflows/`), con permisos de solo lectura y acciones fijadas por SHA:

| Workflow | Qué hace |
|---|---|
| `backend-ci.yml` | Lint, schema, typecheck, build, tests, migraciones en base efímera, drift, **aislamiento multi-tenant** e integración, imagen Docker |
| `frontend-ci.yml` | Lint, tests y build |
| `e2e.yml` | Levanta el compose y corre Playwright; sube capturas y trazas si falla |
| `audit.yml` | `npm audit` de producción; falla con avisos altos fuera de [las excepciones](../.github/audit-exceptions.json) |

**No hay despliegue continuo** todavía: ningún workflow publica nada. El destino es Azure
([ADR 0001](architecture/adr/0001-nube-demo-y-produccion.md)).

Migraciones versionadas en el repo y aplicadas por comando, nunca a mano sobre la base.

## Observabilidad

Objetivo. Hoy están los logs estructurados, Sentry opcional y `/health` y `/ready`; las métricas y las alertas, no.

- **Logs estructurados** con `club_id` en cada línea. **Nunca** datos personales,
  tokens de Mercado Pago ni contenido de archivos importados.
- **Errores** centralizados en Sentry, agrupados por módulo.
- **Métricas técnicas:** latencia p95, tasa de error, duración de los jobs.
- **Métricas de negocio:** tasa de cobranza del período, cargos emitidos vs. cobrados,
  webhooks recibidos vs. conciliados.
- **Métricas de IA:** ver [doc 09](09-ia-en-el-producto.md).
- **Health check** público con estado de base, cola y proveedor de pagos.

Sin esto no se puede responder "¿cómo saben que el sistema está sano?", que es una
pregunta segura en la defensa.

## Preparación de la defensa

Respuestas cortas en el [doc 14](14-propuestas-y-muestra.md#preguntas-probables-de-la-cátedra).

La evaluación es individual y se centra en la **capacidad de defender las decisiones**.
Preguntas probables y dónde está la respuesta:

| Pregunta | Respuesta en |
|---|---|
| ¿Por qué Azure y contenedores? ¿Por qué login propio? | [ADR 0001](architecture/adr/0001-nube-demo-y-produccion.md), [ADR 0002](architecture/adr/0002-autenticacion.md) |
| ¿Cómo garantizan que un club no vea datos de otro? | [05](05-arquitectura.md), RLS + test en CI |
| ¿Qué pasa si Mercado Pago no envía el webhook? | [04](04-pagos-y-mercadopago.md), reconciliación |
| ¿Por qué no guardan el saldo del socio en una columna? | [02](02-glosario-y-dominio.md), el ledger |
| ¿La IA es un agregado o resuelve algo? | [09](09-ia-en-el-producto.md) |
| ¿Qué pasa si el proveedor de IA se cae? | [09](09-ia-en-el-producto.md), degradación al flujo manual |
| ¿Cómo controlan el costo de la IA? | [09](09-ia-en-el-producto.md), presupuesto por club |
| ¿Qué corrigieron de lo que propuso la IA? | [AI-DECISIONS.md](../AI-DECISIONS.md) |
| ¿Cómo escala si entran 200 clubes? | [05](05-arquitectura.md) |
| ¿Qué haría fracasar el producto? | [01](01-vision-y-negocio.md), riesgos |

**Ensayo obligatorio antes de la defensa:** cada integrante responde tres preguntas sobre
un módulo que **no** es el suyo. Si no puede, todavía no está listo.
