# Política de privacidad de MiClub

> ## ⚠️ BORRADOR, sin revisión legal
> Versión de trabajo del 2026-12-27. No está vigente. Ver [lo que falta resolver](pendientes-para-el-abogado.md).

## 1. Quién es quién

| Rol | Quién | Qué decide o hace |
|---|---|---|
| **Responsable de la base de datos** | Cada club: `[NOMBRE DEL CLUB, CUIT, DOMICILIO, CONTACTO]` | Qué socios se cargan, para qué y quién del club los ve |
| **Encargado del tratamiento** | MiClub: `[RAZÓN SOCIAL O NOMBRE, CUIT, DOMICILIO, CONTACTO]` | Guarda y procesa los datos por cuenta del club (art. 25 de la Ley 25.326) |

Respecto de la cuenta con la que alguien entra a MiClub (email y contraseña), el rol de MiClub está
`[A DEFINIR: responsable o encargado]`.

## 2. Qué datos se guardan

- **De cada socio:** nombre, apellido, DNI (opcional), fecha de nacimiento, tipo de socio, estado, fechas de
  alta y baja, disciplinas e inscripciones, becas y descuentos con su motivo.
- **De la cuenta familiar:** nombre, teléfono y email de contacto.
- **De la plata:** cuotas, pagos, anulaciones, comprobantes, descripciones de transferencias bancarias que el
  club pega (pueden traer nombres o documentos de terceros), avisos de cobranza, promesas de pago y sus notas.
- **De quien usa la app:** email, contraseña (guardada como hash, no en texto), sesiones con dirección IP y
  navegador, permisos en cada club y un registro de quién hizo qué.
- **De la planilla que se importa:** se guarda completa mientras se revisa y se borra al confirmar la
  importación. Si no se confirma, queda guardada `[DEFINIR PLAZO DE BORRADO: hoy no hay]`.
- **Cookies:** una de sesión y una que recuerda el dispositivo para proteger el ingreso. No hay publicidad
  ni seguimiento de terceros.

MiClub no pide datos de salud ni otros datos sensibles. El club no debe escribirlos en notas ni en motivos de beca.

## 3. Para qué

Administrar el padrón, emitir y cobrar cuotas, registrar pagos, avisar deudas y dejar constancia de cada
cambio. No se venden datos ni se usan para publicidad.

## 4. Menores de edad

Los clubes cargan socios menores. De ellos se guardan los mismos datos de socio; el contacto es el de la
cuenta familiar. El acceso lo tiene la persona adulta que el club vincula como tutora. El club es quien debe
contar con la autorización de la madre, el padre o quien esté a cargo `[FORMA DE OBTENERLA: A DEFINIR]`.

## 5. Quién ve los datos

- **El dueño del club:** todo lo de su club.
- **El resto del equipo:** solo lo que el dueño le permitió a cada persona (ver padrón, ver deudas, cargar
  pagos, avisar deudores, etc.).
- **El socio o tutor:** lo suyo y lo de las personas a su cargo.
- **Otros clubes:** nada. El aislamiento se aplica en la base de datos.
- **MiClub:** quien opera el servicio puede acceder a la base para soporte y mantenimiento
  `[DEFINIR QUIÉNES, CON QUÉ REGISTRO Y CONFIDENCIALIDAD]`.

## 6. Con quién se comparten

| Tercero | Qué recibe | Cuándo |
|---|---|---|
| **Mercado Pago** | El importe, el concepto de la cuota (que puede incluir el nombre de pila de integrantes) y un identificador de la operación. Los datos de la tarjeta se cargan en Mercado Pago: MiClub no los ve | Cuando un club conecta su cuenta y alguien paga |
| **Proveedor de IA** `[SIN ELEGIR]` | Para importar: una muestra de la planilla **con los nombres a la vista** y los números y emails ocultos. Para identificar transferencias: la descripción del movimiento (números largos ocultos), el importe y el nombre y la deuda de hasta cinco cuentas candidatas y sus integrantes | Solo si la función está activada. Sin ella, la app usa reglas y la persona elige |
| **Alojamiento** (Microsoft Azure, previsto) | Toda la base | Siempre. Región: `[A DEFINIR]` |
| **Registro de errores** (Sentry, opcional) | El error técnico y el identificador del club; sin nombres ni datos de socios | Solo si se configura |
| **Envío de mails** `[SIN ELEGIR]` | Email y el enlace de invitación o recuperación | Cuando exista el envío real; hoy es simulado |

Los avisos por WhatsApp los envía una persona del club desde su propio teléfono: MiClub solo arma el mensaje.

Algunos de estos terceros pueden procesar datos fuera de Argentina `[CONFIRMAR PAÍS Y GARANTÍA DE CADA UNO]`.

## 7. Cuánto se conservan

Nada se borra desde la app: las bajas son lógicas y los registros de dinero son inalterables, para que las
cuentas del club se puedan reconstruir. Los plazos de conservación y de supresión están `[A DEFINIR]`.

## 8. Seguridad

Separación por club en la base de datos, permisos por persona, contraseñas con hash, sesión en una cookie
que el código de la página no puede leer, credenciales de Mercado Pago cifradas, límite de intentos de ingreso
y registros sin datos personales. Cada persona puede sumar, si quiere, un segundo paso
al ingresar (un código de una aplicación de su teléfono), cuando el servicio lo tiene habilitado. Ningún sistema es infalible: ante un incidente, `[PLAZO Y FORMA DE AVISO]`.

## 9. Tus derechos

Podés pedir acceso, rectificación, actualización o supresión de tus datos a tu club o a `[CONTACTO]`.
La Ley 25.326 fija diez días corridos para responder un pedido de acceso (art. 14) y cinco días hábiles para
rectificar o suprimir (art. 16); la supresión no procede cuando hay obligación legal de conservar.

Órgano de control: la Agencia de Acceso a la Información Pública (AAIP).
`[LEYENDA OBLIGATORIA DE LA AAIP (Resolución 14/2018): copiar el texto oficial]`

## Fuentes

- [Ley 25.326, texto en InfoLEG](https://servicios.infoleg.gob.ar/infolegInternet/anexos/60000-64999/64790/texact.htm)
  y [texto actualizado en argentina.gob.ar](https://www.argentina.gob.ar/normativa/nacional/64790/actualizacion),
  consultados el 2026-12-27.
- [AAIP, obligaciones de los responsables](https://www.argentina.gob.ar/aaip/datospersonales/responsables/obligaciones).
- [AAIP, transferencias internacionales](https://www.argentina.gob.ar/transferencias-internacionales).
