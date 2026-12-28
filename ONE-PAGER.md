# MiClub — One-Pager

> Actualizado el 2026-12-27: refleja lo construido. La versión entregada en la Clase 1 está en el historial de Git.

**Trabajo Práctico Integrador — Ingeniería de Software en la Nube**
UTN FRLP · Departamento de Ingeniería en Sistemas de Información · Ciclo lectivo 2026
Hito: Clase 1 · Equipo: Rodriguez Joaquin, Legorburu Lucas, Devida Facundo y Giordani Luca

---

## Nombre del proyecto

**MiClub** — SaaS de gestión de socios y cobranza de cuotas para clubes.

## El problema

Un club de barrio con 300 a 2000 socios cobra la cuota con un Excel, mensajes de
WhatsApp uno por uno y transferencias sin referencia a un alias personal. El
resultado es siempre el mismo: **morosidad alta que nadie mide, cobranza tardía,
y todo el conocimiento en la cabeza de una sola persona**. Cuando el tesorero
renuncia, el club pierde su padrón y su historial de cobranza.

El dolor no es "no tener un sistema de socios". El dolor es **plata que no entra**.

## Propuesta de valor

**Para el club:** cobrás más, antes y con menos trabajo.
**Para el socio:** ves qué debés y pagás desde el celular, sin instalar nada.

1. **Libreta por socio:** qué meses debe cada uno, calculado desde un registro auditable.
2. **Deudores por familia** y aviso por WhatsApp con el mensaje ya escrito.
3. **Pago en línea** con Mercado Pago, con link sin login o desde la cuenta del socio.
4. **Importador** que lee el Excel del club como está.
5. **Permisos por persona** para el equipo y **disciplinas** con categorías, precios, descuentos y becas.

El débito automático y el acceso por QR en portería quedan para después.

## Diferenciador con IA

La IA no es un agregado: ataca las dos fricciones que hoy hacen fracasar la adopción.

| Función | Qué resuelve |
|---|---|
| **Importador inteligente de padrón** | Un LLM interpreta el Excel real del club —columnas con nombres arbitrarios, nombre y apellido en una celda, DNI mal tipeado, fechas en cinco formatos, categorías con typos— y propone el mapeo, la normalización y los grupos familiares detectados. Convierte 2 horas de carga manual en 5 minutos con confirmación humana. |
| **Conciliación semántica de pagos** | Ante una transferencia que dice `TRANSF JUAN P` por $15.000, el sistema propone a qué socio corresponde con score y justificación, combinando reglas baratas con ranking por LLM. Automatiza la decisión más tediosa y más propensa a error del tesorero. |

En ambos casos la IA **propone y el humano confirma**: ningún dato entra al padrón
ni se aplica un peso al ledger sin decisión de una persona.

## Usuarios objetivo

| Rol | Quién es | Qué hace en el sistema |
|---|---|---|
| **Tesorero / Admin** | Voluntario del club, poco técnico, usa el celular. Es quien compra. | Emite el mes, revisa morosos, registra pagos en efectivo, envía recordatorios |
| **Socio** | Cualquiera, de 12 a 80 años. Determina si el producto funciona. | Ve qué debe y paga, con un link o con su cuenta |
| **Operador de portería** *(fase 2)* | Empleado o voluntario en la puerta | Escanea un QR y ve verde o rojo |

**Mercado inicial:** clubes de barrio y asociaciones civiles de La Plata y Gran
Buenos Aires, de 200 a 1500 socios. Multi-tenant desde el día uno.

## Stack

| Componente | Elección | Por qué |
|---|---|---|
| **Frontend** | React + Vite + TypeScript | SPA liviana, pensada para el celular |
| **Backend / API** | Node + Express + Prisma, en contenedor | Un solo proceso portable |
| **Persistencia** | PostgreSQL 16 con **Row Level Security** | El aislamiento entre clubes se aplica en la base |
| **Autenticación** | Propia (Better Auth dentro de la API) | Sin servicios externos; permisos por persona |
| **Jobs** | Cola en Postgres | Sin infraestructura extra |
| **IA** | Proveedor intercambiable (DeepSeek o Claude), sin elegir | Costo por club acotado; sin IA funciona con reglas |
| **Pagos** | Mercado Pago marketplace (OAuth) | La plata cae en la cuenta de cada club |
| **Nube** | Azure (destino; hoy todo local con Docker) | [ADR 0001](docs/architecture/adr/0001-nube-demo-y-produccion.md) |
| **CI** | GitHub Actions | Tests, aislamiento, e2e y auditoría de dependencias |

**Estado:** MVP implementado y probado con datos inventados y pagos simulados; sin desplegar y sin usar por un
club. Detalle en [`docs/05-arquitectura.md`](docs/05-arquitectura.md).

## Decisión de arquitectura más relevante tomada hasta ahora

**La plata cae en la cuenta de Mercado Pago de cada club, conectada por OAuth.**
La alternativa —cobrar en una cuenta propia y liquidar después— era mucho más simple
de integrar, pero nos convertía de hecho en un proveedor de servicios de pago:
custodia de fondos de terceros, obligaciones regulatorias y responsabilidad por
contracargos. El análisis completo está en
[`docs/04-pagos-y-mercadopago.md`](docs/04-pagos-y-mercadopago.md).
