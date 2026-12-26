# 11. Traspaso y revisión de `development`

**Fecha:** 2026-12-26 · **Revisión sobre:** `development` @ `8aa43e3`
**Propósito:** retomar el trabajo desde otra computadora sin perder el contexto. Resume la revisión de cinco agentes (seguridad, UI/UX, infraestructura cloud, calidad de código, brecha a producción), las decisiones tomadas y el orden de corrección.

> Este documento no es una decisión de diseño. Las decisiones que sí lo son tienen que quedar en un ADR.

## 1. Decisiones tomadas

- **Nube:** la demo educativa va en Azure, con los créditos de estudiante de cada integrante, en un entorno compartido. La producción se decide después, en una suscripción paga a nombre de la entidad responsable. Google Cloud sigue como candidato a producción, pendiente de comparar costos con la calculadora oficial y de verificar la elegibilidad de créditos para Argentina.
- **Repositorio:** no se trabaja en un fork. El trabajo se hace en ramas de este repo, con PRs y commits frecuentes, para que el historial muestre la autoría real (doc 10). La producción va en un repo privado o de organización, con su propio dueño.
- **Pendiente de escribir:** el ADR que reemplaza D6 (Supabase) antes de migrar. No se escribió todavía.

## 2. Estado del repositorio

- `main` solo tiene documentación (Fase 0).
- `development` tiene backend (Prisma, migraciones, RLS con test de aislamiento), frontend (Vite + React), CI en GitHub Actions y la infra descrita en `infra/`.
- **PR #17** (abierto desde el 24/12, +8.790 líneas, sin revisión) contiene padrón, Mercado Pago, webhooks, importador y IA. Su autor declara que no verificó la firma de MP, OAuth, Claude ni un padrón real.

## 3. Hallazgos por área (`development` @ `8aa43e3`)

### Seguridad

**Lo que está bien:** RLS forzado en las 7 tablas con datos; rol de runtime sin `BYPASSRLS`, verificado al arrancar; `withTenant` con `SET LOCAL ROLE` y `set_config(..., true)`, sin filtración por el pooler; JWT limitado a ES256/RS256 con issuer, audiencia y expiración validados; ledger inmutable por trigger; montos en `BigInt`; CORS con regex anclada. No hay secretos en el árbol ni en los 112 commits.

**Altos:**
1. Dependencias con vulnerabilidades conocidas según `npm audit`: `body-parser` y `qs` en runtime (express), `prisma` con advisory high, `vite` y `vitest` con critical (en dev). Verificar cada advisory antes de actualizar.
2. Sin autorización por rol: OWNER y ADMIN tienen los mismos permisos en finanzas y pagos. `requireTenant.ts` no verifica `aal`, así que el 2FA para owner no se cumple.
3. Test de aislamiento incompleto: no cubre charges, payments, billing_periods ni payment_allocations.

**Medios:**
- Un ADMIN puede autoascenderse a OWNER: la migración `init_tenancy` le da `UPDATE(role)` sobre membresías. Latente, porque no hay endpoint que lo use.
- Los pagos y cargos aceptan cualquier UUID de cuenta; no existe tabla `accounts` con FK.
- Sin rate limiting ni headers de seguridad (`X-Powered-By` expuesto).
- Token de sesión en `localStorage` sin CSP.

**Bajos:** scrubbing de Sentry que no cubre DNI ni teléfonos; `paidAt` sin límite de fecha; Actions sin `permissions:` en backend y sin pin por SHA.

**Antes de tocar Mercado Pago (aún no hay código):** webhook con firma verificada, tabla de eventos con unique, consulta a la API de MP, tabla de tokens OAuth cifrados y job de reconciliación.

### Infraestructura

**Altos:**
1. Render no fija la rama: `render.yaml` no declara `branch: development`.
2. Las migraciones corren antes de que Render reemplace la instancia; el drift check solo compara contra la base efímera; no hay rollback.
3. Si faltan secrets, los workflows salen con `exit 0` y el check queda verde sin desplegar.
4. La conexión directa de Supabase (puerto 5432) probablemente no resuelva desde los runners de GitHub (IPv6). Conviene migrar por el session pooler.
5. `environments.md` dice que solo `init_tenancy` está aplicada, pero hay cuatro migraciones. Verificar `_prisma_migrations` en la base real.

**Medios:** `DATABASE_URL` documentada en Render sin uso en runtime; sin `connection_limit`; sin alertas ni monitor externo; backups de Supabase Free afirmados en la doc y dudosos (verificar); un solo ambiente que es producción; build sin `npm ci` ni Node fijado; plan de Render no declarado.

**Documentación desactualizada:** `docs/architecture/01` (dice "sin workflow"), `environments.md` (dice "autodeploy"), `docs/10` (promete lint que no existe, y "merge a main → producción" contradice `infra/README.md`).

### UI/UX

- **Flujo principal no usable por un tesorero:** la cuenta corriente pide pegar el UUID de la cuenta, sin buscador de socios. El login pide el UUID del club, con texto de desarrollador.
- **Primera pantalla técnica:** la raíz muestra el estado de `/health` con timestamps ISO.
- **Sesión no restaurada:** hay que volver a ingresar email, contraseña y club en cada visita.
- **Accesibilidad y diseño:** botones de unos 36 px, importes a 0.9 rem, colores repetidos sin variables CSS. Los cargos vencidos se validan pero no se muestran. Bien: contraste AA, `lang="es"` y etiquetas.
- **Pantallas faltantes:** hoy hay tres (estado, ingreso, cuenta corriente). Prioridad: link público de pago del socio.
- **Contradicción de stack:** CLAUDE.md y el ONE-PAGER dicen Next.js con SSR; `docs/05` dice React + Vite, que es lo que hay en el código. Hay que cerrarlo porque el portal del socio depende de esa decisión.

### Calidad de código

**Bug probable de prioridad alta:** la emisión de períodos hace varias consultas por cuenta dentro de una transacción interactiva. Prisma usa 5 s de timeout por defecto. Con DB remota y 40–50 cuentas con pagos, podría superarse. Es una estimación, no medida. Corrección: timeout solo para esa operación, o asignación set-based en SQL, y medir con un club de tamaño real.

**Bugs de prioridad media:**
- `samePayment` no compara `paidAt` ni `notes`: un reintento con la misma `Idempotency-Key` pero otra fecha devuelve 200 con el pago original.
- `pesos(-150)` da `"$ -1,-50"` (hoy no expuesto).
- No se valida que `dueDate` caiga en el mes del período.

**Deuda:**
- `AI-DECISIONS.md`: `AID-019` duplicado, falta `AID-023`, orden roto.
- `transfer-review.ts` no lo usa ninguna ruta ni servicio.
- Capas: `shared` depende de `modules/auth`; una query Prisma dentro de una ruta; una regla de negocio en `finance.routes.ts`.
- Sin lint ni formato en ningún paquete ni en CI.
- TypeScript `^5.9.3` en backend y `^7.0.2` en frontend; `engines` no coincide con Node 20 y 22 de CI.
- Ocho módulos con solo README; `.gitkeep` en carpetas con código; comentarios desactualizados en `app.ts`.
- Frontend: lógica de sesión en `LoginPage`; `getSession` con nombre que choca con el de Supabase; `catch {}` que descarta errores; tests no tipados (`tsconfig` excluye `*.test.ts`).

**Lo que está bien:** `strict: true`; sin `any` ni `@ts-ignore` en backend; montos en `BigInt`; zona horaria explícita; CI que verifica migraciones contra schema (`migrate diff`); registros de dinero inmutables con `CHECK`.

### Brecha a producción

- **Negocio:** no hay club piloto confirmado (D3), ni padrón Excel real (I6), ni decisión sobre el cobro a clubes (D2). Investigaciones I1 e I2 (comisiones y requisitos de Mercado Pago) sin evidencia escrita.
- **Legal:** política de privacidad, T&C y DPA con clubes no existen (Ley 25.326). Falta criterio para datos de menores.
- **Técnico:** no hay producción separada; `MIGRATION_DATABASE_URL` no figura en los secrets; Render Free se duerme; Supabase Free pausa y no tiene PITR; no hay worker ni cron de reconciliación; sin dominio propio; Sentry con DSN vacío; sin runbooks ni rate limiting.
- **Académico:** según el doc 10, los checkpoints del 28/09 y 09/11 y la defensa del 30/11 figuran como vencidos. El repo no alcanza para saber si la cátedra cambió las fechas. Hay 15 de 64 commits (23 %) entre el 20 y el 27/11.

## 4. Orden de corrección propuesto

1. **Ordenar la entrada a `development`:** cargar `MIGRATION_DATABASE_URL`, revisar PR #17 por commit, corregir dependencias vulnerables.
2. **Seguridad de base:** `requireRole` en las rutas, quitar el `UPDATE(role)` de membresías, test de aislamiento para tablas de dinero, tabla `accounts` con FK compuesta.
3. **Despliegue:** fijar la rama en el blueprint, migrar por session pooler, fallar en `development` si faltan secrets, `npm ci` con Node fijado.
4. **Mercado Pago y Claude en sandbox:** firma de webhook, OAuth con `state`, checkout y reconciliación con un pago de prueba. Cerrar I1 e I2 por escrito.
5. **UX mínima para piloto:** buscador de socios, login con selección de club, sesión restaurada, link público de pago.
6. **Calidad:** timeout y medición de la emisión, lint en CI, corregir AI-DECISIONS, documentación desactualizada.
7. **Legal en paralelo:** política de privacidad, T&C, DPA, criterio de menores, consulta sobre AAIP, D9 con contador.

## 5. Verificar antes de decidir

- Precios de Google Cloud, Azure, Supabase, Vercel y Render. Las fuentes consultadas eran parciales o contradictorias.
- Saldo, monto y vencimiento de los créditos de cada cuenta de Azure.
- Elegibilidad de los créditos de Google for Education para Argentina.
- Fechas reales de los hitos del TPI con la cátedra.
- Backups y PITR de Supabase Free en el dashboard.

## 6. Qué no se hizo

- No se modificó código de `development` ni de `main`.
- No se ejecutaron los tests de integración (requieren Postgres).
- No se escribió el ADR de nube.
- No se tocó GitHub más allá de consultar el repositorio.
