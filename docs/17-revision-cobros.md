# 17 — Revisión de cobros, padrón y seguridad
27 de diciembre de 2026 · Base [development, eb015a9](https://github.com/Joacorodriguezz/MiClub/commit/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1)

**Recomendación** — Pedir cambios en #40, #45 y #46. Mantener #33 en borrador. Priorizar la integridad de cobros y datos del padrón antes de reorganizar carpetas.

| PR y revisión | Estado revisado | Condición para integrar |
|---|---|---|
| [#33](https://github.com/Joacorodriguezz/MiClub/pull/33) · fd4c056 | Borrador | Separar identidades, actualizar despliegue y revisar GitGuardian |
| [#40](https://github.com/Joacorodriguezz/MiClub/pull/40) · 2ce09e5 | Borrador | Vincular recibos, alinear contratos y revisar GitGuardian |
| [#45](https://github.com/Joacorodriguezz/MiClub/pull/45) · 8875158 | Abierto | Corregir importación, resolver montos discrepantes y revisar GitGuardian |
| [#46](https://github.com/Joacorodriguezz/MiClub/pull/46) · f5109b5 | Abierto | Fijar la cuenta en cada operación y validar ambas carreras |

## Plan de corrección y seguimiento

El estado corresponde al corte del 27/12. Cada casilla se cierra con un enlace al PR correctivo y a la prueba que verifica el resultado. Los identificadores H1 a H5 siguen el orden de los casos de este informe. Los hallazgos de ramas abiertas se corrigen en sus ramas o sobre ellas para evitar traer funcionalidad incompleta a development.

- [ ] **H5 · payments · development.** Primero cubrir el reintento con cargo distinto. Guardar la selección original y comparar la solicitud completa. Reaplicar la corrección en #45 incluyendo adelantos.
- [ ] **H1 y H2 · payments · #46.** Dos cambios separados para el procesamiento de avisos y la publicación de enlaces. Probar con proveedor simulado y PostgreSQL, controlando el instante exacto del cambio de cuenta.
- [ ] **H3 · imports · #45.** Aislar las correcciones por hoja y versión. Probar la confirmación concurrente y mostrar filas pendientes en la interfaz del #40.
- [ ] **H4 · payments · #40.** Incorporar el vínculo entre intención y pago con migración compatible, RLS y prueba de aislamiento. Acordar con #45 cómo mostrar un recibo de adelanto puro.
- [ ] **Seguridad · #33, #40 y #45.** Clasificar las alertas en privado y registrar su resolución sin copiar secretos. Separar identidades antes del despliegue. Revisar las respuestas públicas y completar la verificación del segundo factor antes de activar el enrolamiento.
- [ ] **Integración · #40, #45 y #46.** Ejecutar la matriz de riesgos de este documento sobre la combinación de ramas. Incluir la cuenta del proveedor y los adelantos al resolver los conflictos.
- [ ] **Arquitectura · backend.** Extraer una regla pura por vez después de cubrir el comportamiento. Empezar por comparar solicitudes de pago. Mantener la transacción por club en cada operación atómica.

### Qué explica la configuración actual

[CLAUDE.md](../CLAUDE.md) exige ledger inmutable, RLS por organización, webhooks idempotentes y confirmación humana. El [doc 05](05-arquitectura.md) organiza por dominio. En el código, una misma función puede coordinar una llamada externa, seleccionar credenciales y actualizar la base. En H1 y H2 las decisiones dependen de datos que pueden cambiar entre esas operaciones. En H3, H4 y H5 falta conservar parte de la identidad de la operación original. El diseño no especificaba esos casos con suficiente precisión para verificarlos automáticamente.

El [CI de backend](../.github/workflows/backend-ci.yml) valida migraciones y ejecuta pruebas con PostgreSQL. El [recorrido E2E](../.github/workflows/e2e.yml) comprueba el navegador. Cada ejecución evalúa una revisión concreta. Un resultado verde en tres PR separados deja sin verificar el contrato entre ellos. Por ejemplo, #45 exige DNI y #40 todavía lo presenta como opcional. El [lint](../backend/eslint.config.mjs) aplica reglas generales de TypeScript sin restricciones entre capas. Las restricciones propuestas más abajo todavía requieren implementación.

La plantilla de PR decía que bastaba filtrar por club **o** usar RLS. Se alineó con la regla 3 de CLAUDE.md. No hay evidencia para atribuir un defecto particular a esa frase. La nueva lista pide también describir qué ocurre si cambia la cuenta, se reintenta la solicitud o se modifica la previsualización.

## Cinco comportamientos reproducidos

Ejecuté servicios reales contra dobles en memoria de persistencia y proveedor. Las pruebas controlan el orden de las llamadas. Las dos carreras demuestran secuencias posibles, sin medir su frecuencia en producción. No se efectuaron cobros ni consultas a servicios reales.

### 1. Alta · #46 cierra un aviso de A tras consultar B

[online.service.ts L672–697](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L672-L697) · [online.service.ts L332–365](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L332-L365)

syncPayment lee A y elige la conexión activa. Cuando withAccessToken vuelve a leer la integración, ya está B. El proveedor simulado devuelve null y el sistema cierra el aviso de A con resultado not-found. La conciliación podría recuperarlo. No se demostró una pérdida definitiva de dinero.

**Corrección** — Propagar cuenta esperada y versión de conexión al obtener, renovar y usar credenciales. Si cambió, buscar la cuenta retenida o dejar el aviso pendiente. Cerrar únicamente avisos cuya cuenta coincida con la efectivamente consultada.

**Aceptación** — Intercalar A→B antes de obtener el token y durante su renovación. Verificar que no se cierre A por un resultado de B. Repetir el aviso y comprobar una sola acreditación.

### 2. Alta · #46 devuelve un enlace después de una desconexión manual

[online.service.ts L487–538](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L487-L538) · [online.service.ts L97–105](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L97-L105) · [online.service.ts L294–320](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L294-L320) · [notices.integration.test.ts L207–226](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/notices.integration.test.ts#L207-L226)

La transacción termina después de crear la intención. Mientras el proveedor prepara la URL no queda un bloqueo activo y el conteo excluye intenciones sin URL. El dueño puede desconectar sin advertencia. La cuenta quedó REVOKED y la llamada original devolvió la URL simulada. Esto puede impedir la acreditación automática.

**Corrección** — Registrar la preparación, incluirla en el cálculo de operaciones abiertas y volver a validar la versión de conexión en una transacción corta antes de publicar el enlace. Si cambió, invalidar la publicación y gestionar la preferencia externa según las capacidades del proveedor. Evitar mantener una transacción durante la llamada remota.

**Aceptación** — Pausar el proveedor falso dentro de createCheckout, desconectar, reanudar y comprobar que no se entregue el enlace obsoleto. La prueba existente bloquea manualmente PostgreSQL y no ejecuta ese recorrido. Probar también dos inicios simultáneos con igual selección.

### 3. Alta · #45 puede asignar el DNI corregido a otra persona

[imports.service.ts L95–119](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/imports/imports.service.ts#L95-L119) · [plan.ts L249–258](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/imports/plan.ts#L249-L258) · [imports.service.ts L125–144](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/imports/imports.service.ts#L125-L144)

El mapa de correcciones usa únicamente el número de fila. Corregí la fila 1 de Ana en la primera hoja y cambié a la segunda hoja. Luis tenía un documento distinto pero la previsualización mostró el de Ana. La confirmación vuelve a calcular esa vista y controla cantidad, insuficiente cuando cambian datos con el mismo número de personas. Se verificó la previsualización, sin persistir altas.

**Corrección** — Asociar correcciones a hoja, fila y versión del mapeo. Invalidarlas cuando cambie la interpretación de la fila. Serializar edición y confirmación con versión o bloqueo coherente. Confirmar exactamente la versión revisada.

**Aceptación** — Dos hojas con filas coincidentes y personas distintas. Probar ida y vuelta, modificación de columna DNI y confirmación de una versión anterior con igual cantidad de personas.

### 4. Alta · #40 puede mostrar el comprobante de otro pago de la misma familia

[intent-result.ts L14–35](https://github.com/Joacorodriguezz/MiClub/blob/2ce09e58d0d36567d327316dea56114a30776ae2/backend/src/modules/payments/intent-result.ts#L14-L35) · [online.service.ts L390–407](https://github.com/Joacorodriguezz/MiClub/blob/2ce09e58d0d36567d327316dea56114a30776ae2/backend/src/modules/payments/online.service.ts#L390-L407)

La consulta elige el pago más reciente que comparte alguna cuota. Simulé un pago P1, su devolución y un nuevo pago P2 de la misma cuota. Para la intención original devolvió P2. El filtro por club y cuenta sigue presente. No observé un cruce entre familias. La selección simulada replica los filtros de Prisma de esta revisión.

**Corrección** — Persistir la relación de cada pago online con su intención, incluyendo duplicados reales. Conservar el historial de reversión. Para registros históricos ambiguos, mostrar estado sin atribuir recibo. Definir qué recibos mostrar si hay varios pagos asociados.

**Aceptación** — P1 devuelto seguido de P2, cobro duplicado, pago parcial y, al combinar con #45, adelanto sin cargos emitidos. En este último caso la búsqueda por chargeIds vacíos no puede encontrar el pago.

### 5. Media · development y #45 aceptan una clave repetida con otro cargo prioritario

[payments.service.ts L35–46](https://github.com/Joacorodriguezz/MiClub/blob/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1/backend/src/modules/payments/payments.service.ts#L35-L46) · [payments.service.ts L78–107](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/payments/payments.service.ts#L78-L107)

En una cuenta con pago ya aplicado a A, repetí la misma clave y monto solicitando B. El servicio devolvió replayed=true y la aplicación a A. No se duplicó el dinero. El cargo solicitado se descarta antes de persistir. #45 compara los adelantos pero sigue omitiendo el cargo.

**Corrección** — Guardar la intención original normalizada, incluido el cargo prioritario y los adelantos. Evitar inferirla desde las aplicaciones contables, que pueden cambiar. Para solicitudes diferentes responder 409. Definir una política explícita para claves históricas sin datos suficientes.

## Seguridad y controles operativos

- **Alta, #33.** [main.bicep L282–286](https://github.com/Joacorodriguezz/MiClub/blob/fd4c056c949fb2549fedaa526a96bc6b63208633/infra/azure/main.bicep#L282-L286) asigna lectura en toda la bóveda. [main.bicep L391–418](https://github.com/Joacorodriguezz/MiClub/blob/fd4c056c949fb2549fedaa526a96bc6b63208633/infra/azure/main.bicep#L391-L418) usa la misma identidad para obtener el secreto administrativo que se comparte con API y worker en líneas 500 y 594. Separar identidades y ámbito de secretos. Verificar en el plan de permisos que los procesos normales carezcan de lectura sobre credenciales administrativas. El borrador no acredita que esta configuración esté desplegada. [Guía de Azure RBAC](https://learn.microsoft.com/en-us/azure/key-vault/general/rbac-guide).
- **Pendiente de clasificación.** Los checks de GitGuardian reportaron dos detecciones en #33, una en #40 y dos en #45. #46 pasó. No se obtuvo detalle suficiente para concluir exposición. Clasificar los hallazgos en el panel, revocar y rotar cualquier credencial real y documentar falsos positivos individualmente.
- **Privacidad, #45.** [online.service.ts L390–418](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/payments/online.service.ts#L390-L418) devuelve estructuras internas de adelantos en el enlace firmado. [advances.ts L46–77](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/finance/advances.ts#L46-L77) incluye nombre completo, identificadores de pago, cuenta y persona, y estado del adelanto. Es acceso con enlace válido. Definir una respuesta pública explícita y limitar sus campos a lo que el pagador necesita. Probar el conjunto exacto de propiedades permitidas para enlace, socio y tesorero.
- **Autenticación, #40.** [identity.ts L46–51](https://github.com/Joacorodriguezz/MiClub/blob/2ce09e58d0d36567d327316dea56114a30776ae2/frontend/src/features/auth/identity.ts#L46-L51) no consume el desafío de segundo factor descrito en [README.md L63–70](https://github.com/Joacorodriguezz/MiClub/blob/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1/backend/src/modules/auth/README.md#L63-L70). El enrolamiento está apagado por defecto. Completar desafío, recuperación y prueba de sesión antes de activarlo. No se encontró evidencia de evasión del segundo factor.
- **Infraestructura, #33.** La base del borrador es 9d85a24. El README de Azure todavía describe SUPABASE_URL, mientras [auth.ts L65–78](https://github.com/Joacorodriguezz/MiClub/blob/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1/backend/src/config/auth.ts#L65-L78) usa la configuración actual de Auth. Revalidar el job de migración, los roles, las variables y las cabeceras de Static Web Apps contra development. El despliegue estático no hereda automáticamente la política de nginx.

## Riesgos por lectura que requieren pruebas de integración

| Prioridad | Evidencia | Prueba y criterio |
|---|---|---|
| Alta | #45 [online.service.ts L525–537](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/payments/online.service.ts#L525-L537) y [online.service.ts L603–618](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/payments/online.service.ts#L603-L618) | Con deuda 100 y adelanto 100, simular ingreso de 100 frente a cotización de 200. Hoy se intenta reservar antes de imputar deuda. Definir tratamiento del importe discrepante y enviar a revisión. No se verificó que el proveedor real genere este escenario. |
| Media | #46 [notices.service.ts L133–151](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/notices.service.ts#L133-L151) | Cuenta trasladada entre clubes, pago ya registrado y devolución parcial informada solo por conciliación. Comprobar aviso al club original sin revelar sus datos al nuevo. Revisar la condición que omite aprobados registrados. |
| Media | #46 [online.service.ts L344–359](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/online.service.ts#L344-L359) y [retired.service.ts L132–151](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/retired.service.ts#L132-L151) | La renovación remota puede durar más que la transacción de 5 s. Simular respuesta a los 6 s y comprobar persistencia y recuperación de credenciales rotadas. |
| Media | #46 [notices.service.ts L102–115](https://github.com/Joacorodriguezz/MiClub/blob/f5109b54588922fee25cdb8a035dfec08a710990/backend/src/modules/payments/notices.service.ts#L102-L115) | Hacer que otro proceso cierre un aviso antes de updateMany. Verificar que respuesta y auditoría solo cuenten los realmente modificados. |
| Media | #40 y #45 [ImportPage.tsx L195–233](https://github.com/Joacorodriguezz/MiClub/blob/2ce09e58d0d36567d327316dea56114a30776ae2/frontend/src/pages/ImportPage.tsx#L195-L233) y [imports.service.ts L179–190](https://github.com/Joacorodriguezz/MiClub/blob/88751582b8d4799231267edc89949eff03a2137f/backend/src/modules/imports/imports.service.ts#L179-L190) | Una fila válida y una pendiente por DNI. Mostrar pendientes, motivo y corrección antes de confirmar. El frontend solo lista descartadas y la confirmación limpia las filas. Alinear también el formulario que anuncia DNI opcional. |

## Clean Architecture aplicada al código

Métricas estáticas con el compilador de TypeScript sobre backend/src/modules. Excluí archivos de prueba. Los conteos incluyen imports de tipos para medir acoplamiento de compilación. Las rutas con consultas se estiman por referencias directas a tx. Las líneas incluyen comentarios y blancos.

| Revisión | Servicios con imports de infraestructura | Servicios con http-error | Rutas con acceso directo detectado | Líneas de online.service.ts |
|---|---:|---:|---:|---:|
| development | 24 | 17 | 8 | 699 |
| #40 | 24 | 17 | 9 | 705 |
| #45 | 25 | 18 | 8 | 753 |
| #46 | 26 | 18 | 8 | 829 |

En development hay 24 servicios. Detecté dependencias en ambos sentidos entre finance y payments, finance y people, memberships y payments, ai e imports, ai y payments. #40 agrega memberships y organizations. Son relaciones agregadas entre módulos. El análisis de imports relativos directos no encontró ciclos entre archivos individuales. No incluye imports dinámicos, reexportaciones ni resolución de índices de directorio.

### Secuencia de refactorización

1. **Primero fijar comportamiento.** Convertir los cinco casos anteriores en pruebas con aserciones. Agregar pruebas con PostgreSQL para concurrencia, aislamiento y transacciones. Mantener las pruebas durante los siguientes pasos.
2. **Extraer casos de uso de pago.** Separar iniciar checkout, publicar preferencia, sincronizar aviso y conciliar. Cada uno debe recibir la identidad de la conexión esperada. Mantener la llamada externa fuera de transacciones largas y reservar a la base las decisiones atómicas.
3. **Aislar reglas puras.** Seguir [allocation.ts L1–25](https://github.com/Joacorodriguezz/MiClub/blob/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1/backend/src/modules/finance/allocation.ts#L1-L25) para comparar solicitudes, decidir imputación y calcular el estado de adelantos. Inyectar fecha y usar centavos enteros. Las funciones devuelven decisiones de negocio. Express traduce errores a HTTP.
4. **Reducir dependencias cruzadas.** [ledger.service.ts L10–16](https://github.com/Joacorodriguezz/MiClub/blob/eb015a9c8a8e816c2fcee0fc915e09c4e3f2aca1/backend/src/modules/finance/ledger.service.ts#L10-L16) importa providerOf de payments y payments importa el ledger. Llevar la etiqueta del proveedor a la proyección del recibo. Exponer una operación financiera que aplique el pago dentro de la misma transacción por club. Evitar un repositorio por tabla.
5. **Hacer cumplir los límites.** Agregar no-restricted-imports en las nuevas carpetas de dominio para Prisma, Express, infraestructura y errores HTTP. Empezar con archivos nuevos y controlar en CI que la deuda existente no crezca. Mantener lecturas SQL especializadas y RLS en adaptadores.

## Integración y verificación

Las simulaciones con git merge-tree dieron tres archivos en conflicto para #45 con #46, cinco para #40 con #45 y ninguno para #40 con #46. Un merge textual limpio no comprueba compatibilidad funcional. Al crear o reutilizar intenciones deben sobrevivir tanto providerUserId como la selección de adelantos. Probar un adelanto, cambio de cuenta, webhook tardío duplicado, reversión y recibo final con los tres PR combinados.

| Ejecución local | Resultado |
|---|---|
| Backend development | 279 de 279 |
| Backend #40 | 288 de 288 |
| Backend #45 | 279 de 279 |
| Backend #46 | 279 de 279 |
| Frontend #40 | 77 de 77 |

Las suites comparten pruebas y sus totales no representan casos únicos. Usé Node 24.16.0, copias temporales de cada revisión y el mismo lockfile de backend, regenerando Prisma por versión. Docker Desktop no respondió y no encontré PostgreSQL local disponible. No ejecuté localmente las suites de integración con base, E2E, Azure ni Mercado Pago real. GitHub mostraba exitosos los trabajos de tests y navegador en #40, #45 y #46. No validan las tres ramas juntas.

### Reproducción de los diagnósticos

Los [escenarios](revision-2026-12-27/check.cjs) y las [métricas](revision-2026-12-27/metrics.cjs) incluyen [resultados de referencia](revision-2026-12-27/resultados.txt). Son diagnósticos históricos con datos ficticios. Imprimen observaciones, por lo que un código de salida cero no certifica una corrección.

Desde la raíz de esta rama, guardar la ruta del informe y luego entrar en el directorio backend de una copia de prueba de una de las cuatro revisiones indicadas abajo. Usar Node 24, las dependencias del lockfile y Prisma generado para esa revisión, sin credenciales reales.

```powershell
$review = (Resolve-Path 'docs/revision-2026-12-27').Path
# En la misma terminal, cambiar al backend de la copia de prueba antes de continuar.
$revision = (git rev-parse HEAD).Substring(0,7)
if ($revision -notin 'eb015a9','2ce09e5','8875158','f5109b5') { throw 'Revisión sin escenario registrado' }
node -r ts-node/register/transpile-only "$review/check.cjs" $revision
node "$review/metrics.cjs"
```

La primera columna de las métricas es el nombre de la carpeta que contiene backend. Siguen los archivos analizados, los servicios con errores HTTP, con infraestructura, con ambos, las rutas, los archivos más extensos, las relaciones bidireccionales y los ciclos detectados. Los dobles reflejan las consultas originales. Para comprobar una corrección, trasladar el escenario a la suite del módulo y afirmar el resultado esperado con la versión corregida.
