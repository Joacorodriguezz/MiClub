# 11 — Migrar a Google Cloud o Azure

> **Histórico (2026-12-27).** Ya se decidió Azure (ADR 0001) y el login es propio: la columna «Hoy» no vale.

Evaluación hecha sobre el código del 2026-12-24. **Dificultad: baja para la API y la base,
media si también se reemplaza el login.** Es el momento más barato: no hay clubes ni datos
reales que mover.

## Pieza por pieza

| Pieza | Hoy | Google Cloud | Azure | Dificultad |
|---|---|---|---|---|
| API | Render | Cloud Run | Container Apps | Baja: hay Dockerfile y no usa nada propio de Render |
| Base | Supabase Postgres | Cloud SQL | Database for PostgreSQL | Baja: migraciones y RLS son SQL estándar |
| Frontend | Vercel | Firebase Hosting | Static Web Apps | Baja: archivos estáticos con redirección a `index.html` |
| Trabajos | Worker en la API | Cloud Run Job + Scheduler | Container Apps Job | Baja: misma imagen, `node dist/jobs.js` |
| Secretos | Paneles de Render y Vercel | Secret Manager | Key Vault | Baja |
| Pipeline | Actions + deploy hook | Actions + Artifact Registry | Actions + Container Registry | Media: hay que reescribir el job de despliegue |
| **Login** | Supabase Auth | Identity Platform | Entra External ID | **Media: es lo único acoplado** |

Mercado Pago, Claude y Sentry no cambian: solo hay que actualizar las URLs registradas en MP.
Supabase Storage no se usa.

## Qué se comprobó

- Las migraciones se aplican, y los tests de integración pasan, con un dueño de la base **sin
  superusuario ni `BYPASSRLS`**, que es lo que dan las bases administradas.
- La imagen corre como usuario sin privilegios, toma `PORT` del entorno, responde `/ready` y
  procesa la cola.

No se desplegó nada en Google Cloud ni en Azure.

## Lo que hay que cuidar

1. **El worker y el escalado a cero.** Cloud Run, por defecto, frena la CPU entre pedidos, y el
   pago se registra *después* de responder el webhook. Hay que asignar CPU siempre con una
   instancia mínima, o correr el job cada minuto. En Container Apps, una réplica mínima.
2. **Los roles de la base.** Crear `miclub_runtime` como miembro de `miclub_app`, igual que en CI.
   La API no puede conectarse con el dueño.
3. **`APP_ENCRYPTION_KEY` se muda tal cual.** Si cambia, se cortan las conexiones de MP y los links.
4. **El costo.** Hoy son planes gratuitos. Una base administrada y una instancia siempre activa
   se pagan todos los meses: cotizarlo antes con la calculadora de cada nube.

## Si se reemplaza el login

- `backend/src/modules/auth/accessToken.ts`: emisor, claves públicas, audiencia y el claim
  `role`, que es propio de Supabase.
- `users.auth_user_id` es un UUID; otros proveedores usan identificadores de otro formato.
  Requiere una migración.
- `frontend/src/features/auth/`: ingreso, registro y recuperación.
- Los usuarios existentes: importarlos o pedirles una contraseña nueva.

## Recomendación

Migrar en dos pasos y **dejar Supabase Auth** en el primero: API, base y frontend. El login se
cambia solo si hay un motivo concreto (exigencia de la cátedra, costo o contrato).

Entre las dos, **Azure**, porque el equipo tiene créditos de estudiantes. Técnicamente son
equivalentes para este proyecto. Antes de empezar:

- El [plan de estudiantes](https://azure.microsoft.com/en-us/free/students) da USD 100 por 12
  meses. Cuando se acaba, Azure desactiva la suscripción: sirve para el TPI, no para un club real.
- Esa suscripción solo deja desplegar en algunas regiones. Se ven en Policy → Assignments →
  "Allowed resource deployment regions". Conviene poner la API y la base en la misma.
- Falta calcular cuánto crédito consume la API siempre activa.
