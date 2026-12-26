# Referencias y direcciones de interfaz

Investigación del 26/12/2026 para las tres direcciones que están en [`direcciones/`](direcciones/).
Solo figuran páginas que se abrieron. De las apps se miró la ficha pública de la tienda o el sitio, no la app por dentro. No se copió ninguna marca, logo ni pantalla.

## 1. Clubes y membresías

| Sitio | Qué hace bien | Qué adaptamos |
|---|---|---|
| [SIGCLU Huracán](https://apps.apple.com/ar/app/sigclu-hurac%C3%A1n/id1611197580) (Trelew) | La app es del club, con su escudo y su rojo. Permite cambiar entre las credenciales de la familia y ver cuánto se debe. | Una sola cuenta para toda la familia y el carnet a un toque. |
| [Lila Clubes](https://apps.apple.com/ar/app/lila-clubes-app-para-socios/id6742110675) | Junta carnet con QR, cuotas y reservas. | El QR para entrar al club. Su violeta genérico tapa la identidad de cada club: acá hacemos lo contrario. |
| [Spond](https://www.spond.com/) | Titular grueso, color cálido, lista de eventos con la fecha como pieza gráfica. | Fechas y números grandes para recorrer una lista rápido. |
| [Heja](https://heja.io/) | Explica cobros, equipo y familia con frases cortas. | Textos de una línea que dicen qué pasa. |
| [Pitchero](https://www.pitchero.com/) | Se dirige a voluntarios que persiguen pagos. | El inicio del administrativo arranca por lo que falta resolver. |

## 2. Billeteras y pagos

| Sitio | Qué hace bien | Qué adaptamos |
|---|---|---|
| [Mercado Pago, App Store](https://apps.apple.com/ar/app/mercado-pago-cuenta-digital/id925436649) | Bloques de color plenos y un mensaje por pantalla. | Un color que ocupa la pantalla en lugar de un detalle. |
| [Ualá](https://www.uala.com.ar/) | Azul a sangre y títulos grandes en voseo. | El tono: directo y de vos. |
| [MODO](https://www.modo.com.ar/) | La acción de pagar es siempre la más visible. | Barra de pago fija abajo, con el importe adentro. |

## 3. Fútbol, clubes y papeles de acá

| Sitio | Qué muestra | Qué adaptamos |
|---|---|---|
| [Carnet de Carlos Gardel, El Litoral](https://www.ellitoral.com/deportes/racing-dio-conocer-carnet-socio-carlos-gardel_0_R6no4MlXJP.amp.html) | Libreta de Racing de los años 30: matrícula, foto y la regla de presentar el carnet con el recibo. | La base de la dirección B: identidad y pagos en el mismo objeto. |
| [Carnet de River de 1914](https://derechadiario.com.ar/deportes/nueva-pieza-historia-river-descubrio-escudo-inedito-carnet-1914) | Tapa de tela lisa con monogramas circulares estampados. | Monograma automático para clubes que no cargaron escudo. |
| [Boletos de colectivo, La Nación](https://lanacion.com.ar/lifestyle/nostalgia-te-acordas-cuando-el-chofer-de-colectivo-daba-el-boleto-nid2248072) | Papelitos de colores, numerados, que la gente guardaba. | El comprobante como objeto con valor propio. |
| [Camiseta de Boca 2018, Reason Why](https://www.reasonwhy.es/actualidad/campanas/nike-rga-buenos-aires-comunicacion-camiseta-boca-juniors) | Letras que mezclan pintores de La Boca y graffiti. | La camiseta y sus dos colores como lenguaje completo. |

## 4. Sitios de diseño

| Sitio | Qué hace bien | Qué adaptamos |
|---|---|---|
| [Sportclub Cambuur, ficha de Awwwards](https://www.awwwards.com/sites/sportclub-cambuur) (nominado) | Club chico con amarillo y azul plenos, letra condensada enorme y cortes en ángulo. | Escala tipográfica y corte diagonal de la dirección A. |
| [Break Point](https://www.breakpoint-club.com/) (listado en Awwwards) | Letra condensada y bloques rectos, sin sombras ni bordes redondeados. | Jerarquía por tamaño y no por cajas. |
| [Lucky Punch](https://www.luckypunch.hamburg/) (listado en Awwwards) | Gimnasio de barrio con dos colores y una letra con carácter. | Dos colores bien elegidos alcanzan. |
| [Garuda 2026](https://garuda2026.offwg.com/home) (listado en Awwwards) | Vestuario con afiches en 3D. | Solo la idea de vestuario. La pantalla de carga y el peso son lo que hay que evitar con mala señal. |

## Las tres direcciones

| | A. La camiseta | B. La libreta | C. La tribuna |
|---|---|---|---|
| Idea | La categoría es el número de la espalda | El año son doce casilleros que se sellan | Cada socio ocupa un asiento |
| Lo primero que ve el socio | Cuánto debe | Qué meses pagó | Su carnet |
| Lo primero que ve la tesorera | El mes llenándose y las camisetas | La caja del día | El plano con 233 asientos |
| Tipografía | Saira, muy condensada | Grenze y Chivo | Encode Sans, ancha |
| Densidad | Baja | Alta | Media |
| Color | Bloques plenos, corte diagonal | Papel teñido, tapa y tinta | Cemento y asientos pintados |
| Movimiento | Las camisetas se cuelgan y se llenan | El sello golpea | Los asientos se pintan |
| Riesgo | Poco lugar para nombres largos de categoría | Puede leerse como antiguo; listas más largas | El plano deja de entrar en un celular con muchos socios |

### Reglas que valen para las tres

- **La deuda no depende del rojo.** Muchos clubes son rojos. Lo pago y lo que se debe se distinguen por forma y por texto.
- **Dos colores por club.** Hoy se guarda uno solo. `tema()` en `direcciones/fuente/comun.js` saca de esos dos colores el texto, la tinta y el botón, y oscurece lo necesario para llegar a contraste AA.
- **La navegación del socio tiene tres lugares.** La del administrativo tiene cinco. No comparten barra.
- **Un botón principal por pantalla**, fijo abajo, con el importe o la cantidad de gente adentro.
- **El carnet no se bloquea por deuda en estos prototipos.** Si un club quiere impedir el ingreso, es una decisión de negocio pendiente, más delicada cuando el socio es menor.

### Autocrítica: qué se rehízo

- A: el importe y el mes ocupaban la mitad del ancho y parecían un encabezado común. Ahora lo llenan. En amarillo, los oscuros daban mostaza: si el segundo color ya es oscuro, se usa ese.
- B: el papel era tan claro que se perdía. Ahora lleva el 15 % del color del club.
- C: había asientos rojos salpicados para imitar la camiseta y se leían como errores. Ahora hay un solo color para lo pago.

## Cómo ver los prototipos

Abrir `A-camiseta.html`, `B-libreta.html` o `C-tribuna.html`. La barra de arriba cambia pantalla y club. También aceptan cualquier par de colores: `?pantalla=socio&c1=0B7A3B&c2=FFFFFF`.
Se editan en `direcciones/fuente/` y se rearman con `node docs/design/direcciones/fuente/armar.mjs`.

En los prototipos responden el selector de cuotas, el total y, en C, el paso entre carnets. Los demás botones y filtros son dibujo.

## Peso y librerías

Tipografías recortadas a los caracteres que usa el español: Saira 76 kB, Grenze 11 kB, Chivo 23 kB, Encode Sans 36 kB. Todas con licencia SIL OFL 1.1. El resto de cada prototipo pesa unos 12 kB comprimido.

Medidas con esbuild, minificadas y con gzip, sin contar React:

| Librería | Peso | Para qué | Recomendación |
|---|---|---|---|
| `lucide-react` (ISC), 10 íconos | 3 kB | Íconos parejos | Sí |
| `uqr` (MIT) | 4 kB | QR del carnet, sin servicio externo | Sí |
| `@base-ui/react` (MIT), diálogo y selector | 65 kB | Foco, teclado y lector de pantalla en paneles y filtros | Solo en el panel administrativo, con carga diferida. En el socio alcanzan `<dialog>` y `<select>` nativos |
| `motion` | 57 kB | Animación | No. Las tres direcciones se mueven con CSS |
