# 14 — Muestra: guion, plan B y preguntas (febrero 2027)

**Actualizado:** 2026-12-27. La muestra es en **febrero de 2027**, día sin definir. Las funciones se congelan
**dos semanas antes**. Las decisiones están en el [doc 06](06-decisiones-abiertas.md).

## Antes de empezar

1. `npm run local:init` (una vez) y `docker compose up --build`. La contraseña de las cuentas es la que
   muestra `local:init` (`DEMO_PASSWORD` en tu `.env`).
2. Para que los datos queden como recién cargados: `docker compose down -v` y `docker compose up`.
3. Dos ventanas del navegador: una normal para la tesorería y una de incógnito, a 390 px, para el socio.
4. Tener a mano [`docs/demo/padron-ejemplo.csv`](demo/padron-ejemplo.csv) y
   [`docs/demo/transferencias-ejemplo.txt`](demo/transferencias-ejemplo.txt). Todo es inventado.

| Cuenta (`@demo.miclub.test`) | Para qué |
|---|---|
| `dueno.alerces` | Recorrido principal |
| `familia.ibarra` | El socio que paga (una titular y dos hijos) |
| `cobrador.alerces` | Solo si preguntan por permisos |
| `tesoreria.alerces`, `socio.doble`, `dueno.lagoazul` | Solo si preguntan por roles o por dos clubes |

## Guion (9 minutos)

Las pantallas nombradas son las de **la libreta** (PR #40, todavía en borrador). Si no se mergeó, usar la
columna «Hoy en `development`». **Ensayar con la versión que se vaya a mostrar.**

| Libreta (PR #40) | Hoy en `development` |
|---|---|
| Inicio («Para hacer hoy») y Deudores | Cobranza |
| El club → Importar socios | Socios → Importar el padrón |
| El club → Transferencias | Transferencias |

### 0:00 — El problema (1 min)

«Un club de barrio cobra con un Excel, mensajes uno por uno y transferencias sin nombre. El problema no es
tener un sistema de socios: es la plata que no entra. Todo lo que van a ver son datos inventados.»

### 1:00 — Quién debe y avisar (2 min) · `dueno.alerces`

1. En **Inicio**, leer «Pendientes» (cuántos socios deben y a cuántos nadie les avisó) y «Quiénes deben más», con la
   disciplina y la categoría de cada uno.
2. Entrar a **Deudores**. Filtrar por una disciplina y una categoría, buscar «Ibarra» y abrir la ficha: qué meses debe. Los
   Ibarra comparten cuenta: son un solo renglón, con los tres nombres.
3. **Avisar**. Mostrar el mensaje ya escrito: le habla a Marcela, que es la adulta de la cuenta, con lo que deben y el link
   de pago. A un socio solo le habla a él.
4. **Abrir WhatsApp** (o mostrar el texto): «lo manda la persona, desde su teléfono».

### 3:00 — El socio paga desde el celular (2 min) · `familia.ibarra` en incógnito

1. Ingresar: ve las cuotas suyas y las de sus dos hijos, y nada de otros socios.
2. **Pagar** → **Pagar con Mercado Pago**.
3. Aparece «Pago simulado». Decirlo: «acá iría Mercado Pago, con la plata entrando a la cuenta del club; en
   la demo no se cobra nada y **este paso no registra el pago**».
4. En la ventana de tesorería, abrir la ficha, tocar **Cobrar** y registrar un pago en efectivo por una
   cuota.
   Volver a la del socio y recargar: la cuota figura paga y tiene recibo.

### 5:00 — Importar el padrón desde Excel (2 min) · `dueno.alerces`

1. **El club → Importar socios** y subir `padron-ejemplo.csv`. Mostrar antes el archivo abierto: nombres en
   una sola celda, mayúsculas mezcladas, todas las filas con DNI, uno escrito con puntos, una fila de total.
2. Mostrar qué entendió de cada columna y los avisos, si los hay. Cada fila es un socio; «Compartir cuenta» es opcional.
3. **Todavía no se guardó nada.** Confirmar **Importar 8 socios**.
4. Frase clave: «la IA propone cómo leer la planilla; una persona confirma».

> Sin clave de un proveedor, la lectura es **por reglas** y la pantalla lo dice. No presentarla como IA.
> Ver «Pendientes antes de la muestra».

### 7:00 — Transferencias sin nombre (1 min 30 s)

1. **Transferencias → Cargar transferencias** y pegar el contenido de `transferencias-ejemplo.txt`.
2. «Marcela Ibarra»: propone la cuenta y explica por qué.
3. «M Ibarra»: ofrece la cuenta como candidata; «sin datos»: ofrece las que deben ese importe.
4. Confirmar la primera con **Recordar esta descripción**. «No se aplica un peso sin que alguien confirme.»

### 8:30 — Cierre (30 s)

«Cada club ve solo lo suyo, la deuda sale de un registro que no se puede editar y lo que falta es probar
Mercado Pago real y validarlo con un club.»

El carnet con QR y la parte técnica se muestran **solo como respuesta a preguntas**.

## Plan B: se cae internet

Todo el recorrido corre en la notebook, sin internet, **si las imágenes ya están construidas**.

| Qué falla | Qué hacer |
|---|---|
| No hay internet | `docker compose up` (sin `--build`) y abrir `http://localhost:5180`. El socio se muestra en la ventana de incógnito a 390 px |
| WhatsApp no abre | Mostrar el texto del mensaje o **Copiar mensaje** |
| La IA no responde | Nada: el importador y las transferencias siguen con reglas |
| Azure no anda | Pasar al compose local. No intentar arreglarlo en vivo |
| La web da error después de reiniciar solo la API | `docker compose restart web` |
| La notebook falla | Video del recorrido grabado la semana anterior (y en un pendrive) |

## Semana de la muestra: lista de control

Azure: tope **US$ 60** hasta la muestra, **una sola copia de la API**, dirección gratuita, encendido solo para
probar y esa semana.

**Siete días antes (primera publicación)**
- [ ] Saldo de créditos y alerta de presupuesto al mail del dueño.
- [ ] Publicar en [modo demo](../infra/README.md#modo-demo-nube-con-datos-inventados): `NODE_ENV=staging`, outbox y cobro simulado; contraseña de demo nueva por entorno.
- [ ] Base exclusiva de la demo (si tiene otros clubes, no arranca). Migraciones, roles y carga de datos.
- [ ] Cambiar la contraseña de una cuenta de demo, volver a correr la carga (`node dist/seed/demo.js`) y comprobar
      que se entra con la de `DEMO_PASSWORD`.
- [ ] Recorrer el guion entero contra la dirección pública, también desde un celular.
- [ ] Probar la restauración de la copia (se acepta perder hasta un día).

**Entre medio**
- [ ] Ensayar dos veces con reloj, las dos personas que puedan presentar.
- [ ] Probar el plan B con el wifi apagado. Grabar el video.
- [ ] Apagar Azure si no se está probando.

**El día**
- [ ] Encender una hora antes y entrar con las dos cuentas (la primera respuesta puede tardar).
- [ ] Datos recién cargados.
- [ ] Volver a correr la carga: restablece la contraseña de las cuentas de demo y cierra sus sesiones, por si
      un visitante las cambió. Entrar después.
- [ ] Compose local ya levantado, en otra pestaña.

**Después**
- [ ] Apagar o borrar los recursos y revisar el gasto.

## Preguntas probables de la cátedra

| Pregunta | Respuesta corta |
|---|---|
| ¿Cómo evitan que un club vea datos de otro? | Row Level Security en Postgres: la API se conecta con un rol que no puede saltarla. Un test en CI intenta leer el club B desde el A y espera cero filas |
| ¿Por qué no hay una columna «saldo»? | La deuda se calcula desde cargos y pagos, que no se editan ni borran: se corrige con contraasientos y queda quién y cuándo |
| ¿Qué pasa si Mercado Pago no avisa, o avisa cinco veces? | El aviso es idempotente y una reconciliación consulta a Mercado Pago por hora. Probado con un proveedor simulado; falta el sandbox real |
| ¿Dónde está la IA? ¿Y si se cae? | Lectura de planillas y sugerencia de transferencias. Siempre confirma una persona y sin IA se usan reglas. El proveedor todavía no está elegido |
| ¿Cómo controlan el costo de la IA? | Presupuesto por club y por mes, muestra chica de la planilla y caché |
| ¿Por qué Azure y no Vercel o Supabase? | Todo en un proveedor, con créditos de estudiante, y el backend es un contenedor con Postgres estándar (ADR 0001) |
| ¿Por qué login propio? | Para no depender de un servicio externo y poder correr todo en local; Better Auth dentro de la API (ADR 0002) |
| ¿Está en producción? | No. Corre en local y en CI; la publicación en Azure es de demo, con datos inventados |
| ¿Cómo escala? | Los datos, las sesiones y la cola de trabajos están en Postgres, así que se pueden sumar copias de la API; algún límite de pedidos hoy se cuenta por copia. En la demo hay una sola a propósito |
| ¿Cómo se despliega? | Todavía a mano. CI valida cada PR; no hay despliegue continuo |
| ¿Quién puede hacer qué dentro del club? | El dueño asigna permisos persona por persona (mostrar con `cobrador.alerces`) |
| ¿Qué hay del carnet? | QR con un código opaco que verifica el equipo del club (está en el PR #40) |
| ¿Qué corrigieron de lo que hizo la IA? | [AI-DECISIONS.md](../AI-DECISIONS.md): por ejemplo, el doble cobro en disciplinas (AID-038) o el límite de intentos que dejaba bloquear a otra persona (AID-039) |
| ¿Hubo revisión cruzada? | En los primeros PR sí; en los últimos no (se integraron sin revisión de otra persona, con revisión asistida). Hay que corregirlo |
| ¿Y los datos de menores? | Borrador de política en [docs/legal](legal/README.md), sin revisión legal; no se cargan datos reales hasta tenerla |

## Pendientes antes de la muestra

- **Elegir el proveedor de IA y probarlo.** El TPI exige la IA como diferencial y hoy la demo corre por reglas.
  El modo demo permite activarlo con `DEEPSEEK_API_KEY` o la de Claude (datos inventados).
- **Cómo mostrar un pago que se acredita solo.** El modo demo exige cobro simulado, que no registra pagos.
  Mostrar el sandbox de Mercado Pago requiere credenciales y hacerlo en local, fuera del modo demo.
- Decidir si el PR #40 entra, y ajustar este guion a la pantalla final.
- Aprovisionar Azure: la infraestructura y la guía están en [infra/azure](../infra/azure/README.md) (modo demo,
  tope de US$ 60 y una sola copia). Falta que el dueño haga el ensayo: nunca se desplegó.
- Confirmar la fecha con la cátedra.

---

# Anexo: propuestas de producto (26/12/2026)

> Registro del análisis previo, escrito sobre `development` antes de integrar el MVP. Varias propuestas ya
> están hechas (búsqueda de socios, sesión, deudores, importador, link de pago, explicación de movimientos,
> permisos). Los competidores **no se verificaron** en los sitios de cada proveedor.

## Propuestas — Propuestas de mejora, por usuario

Convenciones: **Esfuerzo** S (≤ 1 semana de una persona part-time), M (1–3 semanas), L (> 3 semanas o depende de algo externo). **Momento**: `Muestra` (entra en febrero), `Después` (post-muestra o post-defensa).

Competidores: la búsqueda web dio resultados sobre todo de **agregadores** (Capterra, GetApp, Mercado Libre). Precios y funciones se marcan como **no verificados en el sitio del proveedor** salvo que se indique lo contrario.

### A1. Tesorero del club (usuario principal)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| T1 | La cuenta corriente pide pegar el **UUID de la cuenta** (`development`). Inviable para alguien de 50+ años. | Buscador de socios por nombre o DNI que resuelve la cuenta. Ya está en PR #19. | Alto | S | Muestra |
| T2 | La sesión no se restaura: hay que volver a ingresar email, contraseña y club en cada visita. | Sesión persistente con Supabase Auth y selección de club desde una lista de los clubes del usuario (no UUID). PR #19. | Alto | S | Muestra |
| T3 | La primera pantalla que ve es técnica (estado de `/health` con timestamps ISO). | Pantalla de inicio con tres números (cobrado del mes, emitido, morosos) y el próximo paso sugerido. | Alto | S | Muestra |
| T4 | Los cargos vencidos se validan pero no se muestran. | Lista de morosos ordenada por días de atraso, con filtro por categoría. Ya está en el alcance del MVP (doc 03). | Muy alto | S | Muestra |
| T5 | Un pago en efectivo cambia el saldo sin explicación; el tesorero deja de confiar. | **Diferenciador.** Cada movimiento de la cuenta corriente muestra "por qué cambió": cargo emitido, pago aplicado a qué cargo, contraasiento y quién lo hizo. Reutiliza el ledger. | Muy alto | M | Muestra (versión mínima) |
| T6 | Los importes están a 0.9 rem y los botones miden ~36 px: difícil de leer y tocar en celular. | Tokens de tamaño mínimo (botón ≥ 44 px, importe ≥ 1 rem), contraste AA ya cumplido. | Medio | S | Muestra |
| T7 | Recordar a los socios morosos es manual, uno por uno, en WhatsApp. | Generar mensajes `wa.me` en lote con el link personal de cada cuenta. Ya en doc 03 (cierre). Costo cero, sin API oficial de WhatsApp. | Muy alto | M | Después (requiere link de pago) |
| T8 | Si el tesorero se va, el conocimiento se va con él. | Registro de auditoría legible por el club: quién emitió, quién cobró, quién revirtió, con fecha en zona horaria de Buenos Aires. | Alto | M | Después |

### A2. Socio (paga desde el celular, muchas veces por link)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| S1 | El socio no tiene forma de pagar sin pedirle el dato al tesorero. | Link público por cuenta: ve cuánto debe, por qué (cuotas, meses) y paga con Checkout Pro. Sin login. Doc 03, criterio "gama baja con 3G". | Muy alto | L | Muestra (en sandbox) |
| S2 | El socio no sabe si el pago se registró. | Página de estado tras el pago ("Recibido", "Acreditado") que se actualiza sin que el socio recargue. Dependencia: webhook + reconciliación. | Alto | M | Muestra |
| S3 | Un link de pago que pide login o instalar una app se abandona. | Medir en un celular de gama baja con red throttled: tiempo hasta ver el importe. Presupuesto de peso de la página (sugerido: ≤ 150 KB de JS inicial; **a validar**). | Alto | S | Muestra |
| S4 | El socio que paga en efectivo o transferencia no tiene constancia. | Comprobante descargable (PDF simple) por pago aplicado. Doc 03 lo recorta a "comprobante simple". | Medio | M | Después |
| S5 | Los socios de un mismo grupo familiar pagan por separado. | Un link por cuenta familiar que muestra todos los integrantes y su deuda, con un solo pago. Depende de D4 (cuenta familiar). | Alto | M | Después |
| S6 | Lo que el socio ve de su deuda no coincide con lo que dice el club. | Mostrar el mismo detalle que ve el tesorero (cargos y pagos de la cuenta), sin datos de otros socios. | Medio | S | Muestra |

### A3. Administración / secretaría (padrón, altas, bajas, consultas)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| A1 | Migrar el Excel es la barrera de adopción número uno (doc 09). | **Importador inteligente (IA-1)** con previsualización: muestra qué entendió de cada columna y qué descartó, y deja corregir antes de confirmar. Está en PR #17 sin revisar. | Muy alto | L | Muestra (si PR #17 se aprueba) |
| A2 | Dar de baja a un socio borra su historial o lo deja inconsistente. | Baja lógica con motivo, fecha y usuario (regla 6). Sin pérdida de cargos ni pagos. | Alto | S | Muestra |
| A3 | Dos socios con el mismo DNI o mail quedan duplicados. | Detección de duplicados en el importador y al dar de alta, con confirmación humana. Doc 09 (IA-1). | Alto | M | Muestra (dentro de A1) |
| A4 | Las consultas del socio ("¿qué debo?", "¿cómo pago?") llegan a secretaría. | **Diferenciador.** Respuesta automática con el link personal y el estado de cuenta, generada desde el ledger. Doc 13 (asistente) cubre parte de esto; no duplicar. | Alto | M | Después |
| A5 | Alta de socio nuevo con categoría y precio vigente, a mano. | Alta con categoría por defecto según la fecha de alta y el precio vigente en esa fecha. | Medio | S | Muestra |

### A4. Comisión directiva / dirigencia (informes, decisiones)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| D1 | La comisión decide sin números confiables y los pide al tesorero por WhatsApp. | Resumen mensual de cierre (emitido, cobrado, morosidad, variación) exportable a PDF, con fecha de corte. | Muy alto | M | Muestra (versión de tres números + export) |
| D2 | Nadie puede auditar un período cerrado. | **Diferenciador.** Cierre de período inmutable con hash del listado de cargos y firma de quién lo cerró. Regla 1 y 6 del CLAUDE.md. | Alto | M | Después |
| D3 | Cambiar el valor de la cuota pisa lo que ya se cobró. | Precios con vigencia (doc 03): el cambio aplica desde una fecha, sin tocar cargos ya emitidos. | Alto | S | Muestra (si el modelo de precios ya lo soporta; **verificar**) |
| D4 | No hay forma de ver cuánto cuesta la morosidad en el tiempo. | Serie mensual de tasa de cobranza (métrica norte, doc 01). | Medio | S | Después |

### A5. Operador de MiClub (soporte, onboarding, operación)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| O1 | Dar de alta un club requiere que el equipo meta mano (señal de no-SaaS, doc 07). | Alta de club en una sesión: datos del club, owner, conexión de Mercado Pago y carga del padrón, con checklist de estado. | Muy alto | M | Muestra (flujo guiado, no self-service) |
| O2 | No hay forma de saber si un club tiene la conexión de MP sana. | **Diferenciador operativo.** Panel interno por club con: MP conectada, último webhook, último job de reconciliación, cargos sin conciliar. Sin datos personales (doc 10, observabilidad). | Alto | M | Muestra (vista mínima) |
| O3 | Un error del tesorero se resuelve por mail con el dueño de la base. | Acciones de soporte auditadas (anular, revertir con contraasiento) desde panel interno, con motivo obligatorio. | Alto | M | Después |
| O4 | El número de "clubes activos" se confunde con clubes que pagan. | Métrica de activación: club con al menos un período cobrado. | Medio | S | Después |

### A6. Competencia: qué existe y en qué nos diferenciamos

Fuentes: resultados de búsqueda sobre agregadores (Capterra, GetApp, Mercado Libre). **Ninguno de estos datos fue verificado en el sitio del proveedor.** Los precios se citan solo como referencia y pueden estar desactualizados.

| Producto | Lo que se informa (no verificado) | Grieta que deja abierta |
|---|---|---|
| **Clubbi** | Socios, cuotas, cobro con Mercado Pago y avisos por WhatsApp; plan gratis hasta 60 socios; planes pagos desde ~ARS 25.000/mes según un listado | Sin débito automático mencionado; sin diferencial de auditoría visible |
| **ClubAr** | Cuotas y pago online con Mercado Pago, credencial QR; plan "Esencial" desde ~ARS 28.000/mes hasta 200 socios (fuentes distintas) | Precio fijo por tramo de socios; sin trazabilidad de ledger mencionada |
| **Clubin** | Padrón, cuotas con Mercado Pago o efectivo, factura electrónica ARCA, carnet QR; plan Pro ~ARS 109.000/mes con débito automático (otro listado da ~ARS 69.000 para un plan "Club": **precios contradictorios**) | Precio alto para clubes chicos; no queda claro si el débito es por plan o por socio |
| **Forzapp** | Cobros recurrentes con Mercado Pago, reservas, control de acceso con QR; dice operar con ~20 entidades (dato de Mercado Pago) | Orientado a gimnasios y clubes deportivos, no a cuota de socio de club de barrio |
| **CuotaQ** | Cobranza recurrente con Mercado Pago, WhatsApp Business API; empresa de 2024 (dato propio) | Enfoque en recurrencia; sin datos de precio |
| **Gestión Socios** | Padrón, cuotas y carnets digitales; en comparadores para Argentina y Latinoamérica | No se encontró precio ni integración de cobro confirmada |
| **Excel + WhatsApp + alias** | Gratis, ya funciona | No escala, no audita (doc 01) |

**Lo que MiClub puede defender como diferencial, y que ninguna de estas referencias menciona claramente:**

1. **Ledger explicable para el tesorero** (T5) y **cierre auditable para la dirigencia** (D2): la plata se explica movimiento por movimiento.
2. **Importador que muestra lo que entendió** (A1), con confirmación humana y reporte de descartes.
3. **Aislamiento multi-club probado en CI** (RLS), relevante para quien administra varios clubes o para una federación futura.
4. **Plata en la cuenta de Mercado Pago del club** (D1 de doc 06): MiClub no custodia fondos.

Pendiente de verificar: si alguno de los competidores ya ofrece trazabilidad de movimientos o cierre de período. Se verifica con prueba gratuita o con la documentación pública de cada uno, no con listados.
