# 16 — Sistema visual del frontend

**Primero el dato, con la cara del club.** La información se organiza como aprobó el dueño (AID-046). La identidad sale de la
libreta de socio (AID-062): tapa del color del club, escudo con iniciales, línea de margen y sello en lo pagado. El color
está alrededor de los números, nunca detrás.

Código: `frontend/src/app/index.css` (tokens y lo que ve quien paga), `app/admin.css` (club, cuenta del socio e ingreso),
`shared/components/` y `shared/utils/theme.ts`.

## Dónde va cada cosa

| Quién | Menú |
|---|---|
| Club, computadora | Inicio, Deudores, Socios, Cuotas, Transferencias (con cantidad), Disciplinas, Planteles, Configuración |
| Club, celular | Inicio, Deudores, Socios, Más |
| Director técnico | Planteles, y Configuración (Más, en el celular) |
| Socio | Inicio, Recibos, Carnet, Ayuda |

En Configuración: tipos de socio, descuentos y becas, reglas de cobro, importar, medio de cobro, equipo y permisos, actividad, datos del
club, ayuda e ingreso en dos pasos. Cada ítem aparece solo con su permiso. El ingreso en dos pasos es de la persona, no del
club: el socio lo tiene al pie de Inicio, y no aparece si la API dice que no está disponible (salvo a quien ya lo activó). Lo secundario está a un clic, con dos niveles como máximo.

## Color y tipografía

El color del club va en la tapa: el menú, el encabezado y el escudo, además de los links y el botón principal. El papel es casi
blanco, apenas teñido. **La deuda va siempre en tinta sobre papel**, nunca en rojo ni en el color del club: hay clubes rojos, y
a esos les toca papel y líneas neutras.

| Dónde | Tapa |
|---|---|
| Club, celular | Encabezado compacto y menú al pie |
| Club, computadora | Solo el menú lateral: el encabezado va en tinta, para no repetir el color |
| Cuenta del socio y link de pago | Encabezado en cualquier tamaño, más grande en Inicio |
| Carnet | Rodea la hoja; el QR va siempre negro sobre blanco |
| Ingreso | Los colores de MiClub, en `MICLUB` (`theme.ts`). El favicon los repite y un test lo controla |

El encabezado se hereda: alcanza con que la pantalla sea `.page` y empiece con `Back`, `header` o `h1`. La banda de lado a
lado es `border-image: var(--tapa)` (`--tapa-pie` suma la franja del segundo color).

El club elige un color obligatorio y otro opcional. `clubTheme(color, segundo)` calcula el resto y garantiza AA (4,5:1)
con cualquier par, incluidos amarillo y blanco. Lo verifica `theme.test.ts`.

| Token | Uso |
|---|---|
| `--club`, `--sobre-club`, `--segundo` | Tapa, texto encima y franja que la remata |
| `--fuerte` | El color del club oscurecido hasta leerse sobre el papel: links, sello y raya de las tablas |
| `--boton`, `--sobre-boton`, `--filo` | Botón principal, su texto y su borde |
| `--papel`, `--raya` | Fondo de la pantalla; línea de margen de las listas |
| `--tinta`, `--gris` | Texto y deuda; texto secundario |
| `--linea`, `--linea-fuerte`, `--suelo` | Divisores; bordes; fondo de lo elegido y de los avisos |
| `--control` | Borde de lo que se completa (3:1 contra el papel) |
| `--foco` | Contorno del foco. Sobre la tapa pasa a `--sobre-club` |
| `--error` | Errores y acciones sin vuelta. No cambia con el club |
| `--e1` a `--e6`, `--lado`, `--pie`, `--toque` | Espacios, aire a los costados, alto del menú al pie y de lo que se toca |

Tipografía: **Chivo** para todo lo que se lee y todos los importes, con cifras tabulares. **Grenze** (`--titulo`, un solo peso)
para títulos, escudo y nombre del club; nunca un importe. Las dos son de Omnibus-Type (licencia OFL) y las sirve la app.
Mientras baja Grenze se usa una letra del sistema ajustada a su medida («Grenze espera»), para que nada se corra.

## Tablas

Lo comparable va en `Table` (`shared/components/ui.tsx`): nombre primero, columnas por importancia, números a la derecha,
encabezado fijo y un renglón por cosa. Con `stack`, en el celular cada fila se reacomoda en dos o tres líneas; con `pick`
empieza con una casilla. Cada celda dice dónde va:

| Clase | En el celular |
|---|---|
| `name` | Primera línea |
| `main` | A la derecha, el número que importa |
| `under` | Debajo del nombre, en gris |
| `side` | Debajo del número, en gris |
| `full` | Ocupa toda la fila (se suma a `name` o `under`) |
| `act` | Acciones, en la última línea. `act beside`: debajo del número |
| `off-phone` | No se muestra |
| `pick-field` | Un selector, a todo el ancho |

`unit` es un texto que aparece solo en el celular, donde no hay encabezado que lo diga («Falta $ 285.750»). Una fila que
abre algo lleva `row-link` y un solo link o botón `open`, que ocupa todo el renglón.

## Piezas

- `ui.tsx`: `Table`, `Section`, `Money`, `Field`, `Notice`, `Loading`, `Loaded` (cargando, error con reintento o datos),
  `ClubLine` (escudo y nombre), `Crest` (escudo con iniciales, `initials.ts`; no hay logos), `Seal` (tilde sellado de lo pagado)
  y `Stamp` («Al día»).
- `layout.tsx`: `PageHeader`, `Back`, `Empty` (con `settled` lleva el sello), `Done`, `ClubBar` (escudo y club arriba
  del encabezado). Volver: `SETTINGS` para lo que está en Configuración y `MORE` para
  lo que en la computadora está en el menú (se ve solo en el celular).
- `Dialog.tsx`: `Dialog` y `Confirm`. `lists.tsx`: `SearchBar` y `Chips` (filtros activos). `Menu.tsx`: acciones
  secundarias. `Split.tsx`: lista y ficha, una por vez; al volver, la lista queda donde estaba.
- `features/libreta/LibretaView.tsx`: `YearTable` (mes por mes) y `OwedList` (qué falta pagar). Con `flat` son de una sola
  persona y no repiten su nombre.
- `pages/PersonPage.tsx`: la ficha del socio. `.plays` (disciplina, con la categoría como título), `.deeds` (acciones con
  ícono y texto) y `Facts` (datos: uno nuevo es un renglón más de la lista, y el que falta no deja hueco). Lo que comparte
  con la ficha de una cuenta está en `features/accounts/record.tsx`.
- `features/accounts/forms.tsx`: `VoidLateFeeForm`, anular un recargo (dice qué pasa con lo ya pagado), y los demás formularios
  de la cuenta. `features/rules/rules.ts`: los ejemplos en pesos de las reglas de cobro.
- `features/payments/`: `Dues` (elegir y pagar), `PaymentReturn` (cómo terminó un pago), `OfflineWays` (transferencia y
  efectivo) y `useOpenCheckouts` (confirmar cuando la API frena un cambio por cobros abiertos).
- `features/auth/PasswordField.tsx`: contraseña con «Mostrar». `Gate` (`LoginPage.tsx`): marco del ingreso.
- `features/auth/twoFactor.ts`: pedidos y mensajes del segundo paso; `useTwoFactor()` dice si hay que ofrecerlo.
  `LostAccess`: a quién pedir ayuda sin teléfono ni códigos, el mismo texto en todos lados. `shared/components/Qr.tsx`.
- `features/help/guides.tsx`: guías de ayuda. Un test comprueba que los botones que nombran existan.
- `features/permissions/AccessContext.tsx`: `useAccess().can()` y `Needs`.

## Reglas

1. Un dato se muestra una sola vez, y el mismo dato da el mismo número en todas las pantallas. Los totales los calcula la
   API; `pesos()` y `parsePesos()` son la única conversión de centavos.
2. «La cuota de un mes» son las cuotas de ese período, venzan cuando venzan. Los recargos y los demás cargos se cuentan
   aparte. Un mes con la cuota paga y el recargo sin pagar dice cuánto falta de «recargo»: el tilde solo no alcanza.
   Una regla que cambia lo que se cobra muestra un ejemplo en pesos antes de guardar.
3. Un botón principal por pantalla. Sin tarjetas apiladas, bloques negros ni íconos que no agreguen información. El sello
   va solo en lo pagado o al día, acompañado de texto.
4. Celular primero: 390 y 360 px sin desborde y 44 px para lo que se toca (`tap` en un link suelto dentro de un texto).
   Con la letra al 200 % no se corta nada: `@container (max-width: 15rem)` pone uno abajo del otro lo que iba lado a lado,
   y la barra del pie crece (`useBottomNav` guarda su alto en `--pie`). Lo que se pega arriba o llena el alto de la
   pantalla descuenta `--franja`, el alto del aviso de la demo.
5. AA, foco visible, teclado, `<dialog>` con título y `prefers-reduced-motion`. Ningún estado se dice solo con color.
6. Los filtros van detrás de un botón, y los activos quedan a la vista para quitarlos.
7. Lo que la persona no puede hacer no aparece. Una pantalla sin permiso dice cuál falta y a quién pedirlo.
8. Toda pantalla tiene su estado de carga, vacío y error, y el vacío dice qué hacer.
9. El nombre del medio de cobro viene de la API. «Acreditado» lo dice solo la API, cuando el pago está en la cuenta; si se
   devolvió, se dice, y sin saber cuál es el recibo no se muestra uno. Dos cuentas con el mismo nombre se distinguen por
   teléfono y final del DNI (`sameName.ts`). Un error nombra el campo como en la pantalla (`labels.ts` en la API). En el
   club, cada pago dice por dónde entró: app, efectivo o transferencia.
10. Preparar un aviso no es avisar: se anota recién al abrir WhatsApp, y lo manda la persona.
11. El QR del carnet abre `/c/<código>`, con un código opaco. El equipo del club ve nombre, tipo de socio, disciplina con
    su categoría y si está al día; cualquier otra persona, lo mismo que con un código inexistente. «Al día» es de cada
    socio, no de la familia. Lo que es de la cuenta cuenta para quien figura como titular o, si no hay, para el adulto de
    más edad, nunca para un menor; si no se puede saber, no marca a nadie y el equipo ve «La cuenta tiene un cargo sin
    pagar». Con cuotas vencidas el carnet vale y avisa, salvo que el club elija lo contrario.
12. Se escribe en rioplatense con «vos», en frases llanas. Se dice «recibo», nunca «factura», y «por adelantado» o «a
    favor para la próxima cuota», nunca «saldo a favor». Los roles van en castellano (`roles.ts`): ADMIN no equivale a tesorero.
13. El centro es la persona, no la cuenta. Socios tiene un renglón por persona, y su ficha dice arriba quién es, qué juega y en
    qué categoría, qué se puede hacer y qué debe. Las otras personas de la cuenta aparecen solo si las hay («Comparte cuenta
    con…»): con una sola no se habla de familia ni de grupo. Cada uno muestra lo suyo; el total de la cuenta va aparte, y lo que
    se le cobró a la cuenta es de quien figura como responsable, así nada se suma dos veces.
    Deudores se filtra igual que Socios (`SportPickers`) y tiene un renglón por socio, o uno solo por cuenta compartida, con
    los nombres. Las cantidades son siempre de socios, en Inicio y en Deudores, y los importes de las dos suman lo mismo.
    Primero van los que deben más meses y después más monto; quien se dio de baja y debe figura como «De baja».
    El aviso le habla al socio o al adulto responsable; a un menor no se le reclama. «Familia» queda para lo que es de un
    grupo, como el descuento por hermano.
    Dónde va lo que falta cargar: contacto propio y de emergencia, en `Facts`; la posición, en el renglón de cada disciplina
    (`.plays`), porque es de la inscripción; la foto, en el encabezado, y la carga el socio; el apto médico, en `Facts`, solo
    «vigente» o «vencido» salvo para quien tenga su permiso. Sin el dato no se muestra nada.
  En Datos se muestra un único contacto cuando la persona está sola: el de la cuenta. Si comparte cuenta, se rotula ese
  dato «Para avisos de pago» y también se muestra su contacto propio. El contacto de emergencia, con teléfono tocable, solo
  aparece en la ficha; nombre y teléfono se cargan juntos. La posición se edita desde el renglón de la disciplina.
14. Algo que la persona tiene que guardar (códigos de recuperación) se muestra antes de activar lo que depende de eso, y no
    se sigue sin marcar que lo guardó. Salir a la mitad deja todo como estaba.
14. Adelantar cuotas va siempre después de lo que se debe y plegado (`AdvancePicker`): elegir un mes marca toda la deuda, y
    sacar una deuda quita los meses. Lo que sobra de una transferencia se muestra en pesos antes de confirmar. Un dato que
    no se pudo calcular se dice así, nunca como cero.
15. Lo que impide guardar se corrige en la misma fila (`PendingDni`). Si otra persona cambió lo que se estaba mirando, se
    muestra lo nuevo, lo escrito queda a la vista y no se reenvía solo.
16. Un color o tamaño nuevo entra como token. Si depende del club, se calcula en `theme.ts` con su test.
