import type { ReactNode } from 'react';
import { LostAccess } from '../auth/LostAccess';

export interface Guide {
  slug: string;
  title: string;
  detail: string;
  /** Solo se ofrece a quien puede hacerlo (`owner`: el dueño). Sin permiso, es de la cuenta propia. */
  permission: string | null;
  steps: ReactNode[];
  /** Lo que suele preguntarse después. */
  notes: { title: string; text: ReactNode }[];
  action: { to: string; label: string };
}

/** Los nombres entre <b> son los que se leen en la pantalla: si cambia un botón, cambia acá. */
export const GUIDES: Guide[] = [
  {
    slug: 'cobrar', title: 'Cobrar', detail: 'Anotar un pago en efectivo o por transferencia', permission: 'payments.record',
    action: { to: '/deudores', label: 'Ir a Deudores' },
    steps: [
      <>Buscá al socio en <b>Deudores</b> o en <b>Socios</b> y abrí su ficha.</>,
      <>Tocá <b>Cobrar</b>. El importe viene con toda la deuda: cambialo si pagó otra cosa.</>,
      <>Elegí cómo pagó y la fecha. Si te pagó ayer, poné la de ayer.</>,
      <>Confirmá. Desde el aviso podés abrir el recibo.</>,
    ],
    notes: [
      { title: 'Si paga desde la app', text: 'No tenés que anotar nada: el pago se acredita solo y en la ficha dice que entró por la app.' },
      { title: 'Si paga una parte', text: 'Se descuenta de lo más viejo primero. En «Más datos» podés elegir a qué cuota va.' },
      { title: 'Si quiere adelantar cuotas', text: 'Al registrar el pago, abrí «Adelantar cuotas» y marcá los meses. Primero se cubre todo lo que debe. Si te transfirió de más, elegí qué meses adelanta o dejá el resto para revisar: aparece en los pendientes de Inicio.' },
      { title: 'Si tiene un recargo por mora', text: 'El pago cubre primero las cuotas y después los recargos. Si no corresponde, abrilo en «Todos los movimientos» y tocá «Anular el recargo».' },
      { title: 'Si te equivocaste', text: 'Abrí el pago en la ficha y tocá «Revertir». Queda en la historia con el motivo y la deuda se vuelve a abrir. Hace falta el permiso para anular pagos.' },
    ],
  },
  {
    slug: 'avisar', title: 'Avisar', detail: 'Mandar por WhatsApp lo que debe cada uno', permission: 'debtors.notify',
    action: { to: '/deudores', label: 'Ir a Deudores' },
    steps: [
      <>En <b>Deudores</b>, elegí una pestaña según cuántos meses deben. Podés ver solo una disciplina o una categoría y, en <b>Filtros</b>, a quienes no avisaste.</>,
      <>Marcá a quienes quieras y tocá <b>Avisar</b>.</>,
      <>MiClub escribe un mensaje para cada uno, con lo que debe y el link para pagar. Si comparten la cuenta, va uno solo, al adulto responsable.</>,
      <>Tocá <b>Abrir WhatsApp</b> y mandalo desde tu teléfono. Después pasás al siguiente.</>,
    ],
    notes: [
      { title: 'Nada se manda solo', text: 'El aviso queda anotado cuando abrís WhatsApp. Si salteás a alguien, sigue sin avisar.' },
      { title: 'Si no tiene teléfono', text: 'Podés copiar el mensaje y mandarlo por otro lado, o cargar el teléfono desde la ficha, con «Editar».' },
      { title: 'Si te dice cuándo paga', text: 'Anotalo en la ficha con «Anotar promesa». Si la fecha pasa y no pagó, aparece en los pendientes de Inicio.' },
    ],
  },
  {
    slug: 'importar', title: 'Importar socios', detail: 'Pasar el padrón desde tu planilla', permission: 'members.edit',
    action: { to: '/importar', label: 'Ir a Importar' },
    steps: [
      <>Subí la planilla como la tenés, en Excel o CSV, y tocá <b>Leer planilla</b>.</>,
      <>Mirá qué dato tomamos de cada columna. Si alguno no corresponde, cambialo y tocá <b>Aplicar cambios</b>.</>,
      <>Si a alguien le falta el DNI o está repetido, escribilo en su fila y tocá <b>Guardar</b>.</>,
      <>Mirá las filas que quedan afuera y los avisos. Al final, confirmá la importación.</>,
    ],
    notes: [
      { title: 'Hasta que confirmás no se guarda nada', text: 'Podés salir y volver a empezar con otra planilla.' },
      { title: 'Si falta el DNI', text: 'Ese socio no entra: cada uno necesita su DNI, y no puede ser el de otro. El resultado te dice cuántos quedaron afuera y en qué fila están.' },
      { title: 'Si varios pagan juntos', text: 'Cada fila entra como un socio con su cuenta. Si querés que hermanos o una pareja compartan la cuenta, abrí «Compartir cuenta» y marcalos. También se puede hacer después, desde la ficha.' },
      { title: 'Después de importar', text: 'Poné el precio de cada tipo de socio. Recién ahí podés emitir la primera cuota.' },
    ],
  },
  {
    slug: 'directores-tecnicos', title: 'Sumar a un director técnico', detail: 'Que vea a sus jugadores, sin deudas ni pagos', permission: 'owner',
    action: { to: '/club/equipo', label: 'Ir a Equipo y permisos' },
    steps: [
      <>Tocá <b>Invitar a alguien</b>, escribí su email y elegí la plantilla de director técnico.</>,
      <>Cuando acepte la invitación, tocá <b>Planteles</b> en su renglón y elegí sus categorías.</>,
      <>Al ingresar ve a sus jugadores con la posición, la edad y el contacto de emergencia.</>,
    ],
    notes: [
      { title: 'Si hay ayudantes', text: 'Podés darle la misma categoría a más de una persona.' },
      { title: 'Cuando cambia la temporada', text: 'Sigue a cargo de la categoría con el mismo nombre, con los jugadores de ese año. Si le cambiás el nombre a una categoría, volvé a asignarla.' },
    ],
  },
  {
    slug: 'partidos', title: 'Cargar un partido', detail: 'Quiénes jugaron, los cambios y los minutos', permission: 'matches.edit',
    action: { to: '/planteles', label: 'Ir a Planteles' },
    steps: [
      <>Abrí la categoría y tocá <b>Cargar partido</b>. El resultado lo podés completar después.</>,
      <>Tocá <b>Armar la lista</b> y marcá quién es titular y quién suplente.</>,
      <>Con cada cambio, tocá <b>Agregar cambio</b>: el minuto, quién sale y quién entra.</>,
      <>Los minutos de cada uno se calculan solos. Si alguno no está bien, tocá <b>Corregir minutos</b>.</>,
    ],
    notes: [
      { title: 'Si juega alguien de otra categoría', text: 'En la lista, abrí «Sumar de otra categoría». Aparecen los de la misma liga que tengas a cargo.' },
      { title: 'Si no se cuentan minutos', text: 'La disciplina no tiene duración cargada. Se define en Disciplinas, o en los datos de cada partido.' },
    ],
  },
  {
    slug: 'mediciones', title: 'Cargar mediciones', detail: 'Estatura, peso y antropometría de los jugadores', permission: 'measurements.manage',
    action: { to: '/planteles', label: 'Ir a Planteles' },
    steps: [
      <>Abrí la categoría y tocá <b>Cargar mediciones</b> para anotar la estatura y el peso de todos juntos.</>,
      <>Para ver la evolución, tocá el nombre del jugador.</>,
      <>Si tenés el permiso de antropometría, ahí mismo tocá <b>Cargar una toma</b> y completá las medidas que tomaste.</>,
    ],
    notes: [
      { title: 'Si te equivocaste', text: 'Anulá esa medición y cargá la correcta. Las medidas no se cambian: queda el registro.' },
      { title: 'Quién las ve', text: 'Solo quienes tienen el permiso, y de las categorías que les asignó el dueño. El socio no las ve.' },
    ],
  },
  {
    slug: 'transferencias', title: 'Identificar transferencias', detail: 'Decir de quién es cada una que llegó al banco', permission: 'transfers.reconcile',
    action: { to: '/transferencias', label: 'Ir a Transferencias' },
    steps: [
      <>Si la función está prendida, en <b>Transferencias</b> tocá <b>Cargar transferencias</b> y pegá los movimientos del banco. Si está apagada, resolvé las que quedaron pendientes.</>,
      <>En la lista vas a ver de quién parece ser cada una. Tocá la que quieras resolver.</>,
      <>Elegí al socio. Si no está entre los sugeridos, buscalo por apellido.</>,
      <>Confirmá. Recién entonces se registra el pago y baja la deuda.</>,
    ],
    notes: [
      { title: 'La sugerencia puede fallar', text: 'Mirá el nombre y lo que debe cada uno antes de confirmar: puede haber dos con el mismo apellido.' },
      { title: 'Si mandó de más', text: 'Te decimos cuánto sobra. Elegí qué cuotas adelanta, o confirmá y el resto queda en «Pagos para revisar».' },
      { title: 'Si no es una cuota', text: 'Tocá «No es de un socio» y sale de la lista sin registrar ningún pago.' },
    ],
  },
];

/** De cualquier persona, del club o socio. Se muestra solo si se puede activar o ya lo tiene. */
export const TWO_FACTOR_GUIDE: Guide = {
  slug: 'ingreso', title: 'Ingresar en dos pasos', detail: 'Cuidar tu cuenta con un código del teléfono', permission: null,
  action: { to: '/club/ingreso', label: 'Ir a Ingreso en dos pasos' },
  steps: [
    <>Instalá en tu teléfono una aplicación de códigos, como Google Authenticator o Microsoft Authenticator.</>,
    <>En <b>Ingreso en dos pasos</b>, tocá <b>Activar</b> y escribí tu contraseña.</>,
    <>Escaneá el código QR con la aplicación, o copiá la clave si estás en el mismo teléfono.</>,
    <>Guardá los códigos de recuperación fuera del teléfono y marcá <b>Ya los guardé</b>.</>,
    <>Escribí el código de 6 números que muestra la aplicación. Desde ahí te lo pedimos cada vez que ingreses.</>,
  ],
  notes: [
    { title: 'Es opcional', text: 'Lo decide cada persona para su cuenta, y se apaga desde la misma pantalla con la contraseña.' },
    { title: 'Si el código no sirve', text: 'Cambia cada 30 segundos y sirve una sola vez: esperá el siguiente. Si sigue fallando, poné la hora del teléfono en automático.' },
    { title: 'Si perdés el teléfono', text: 'Al ingresar, tocá «Usar un código de recuperación». Una vez adentro, desactivalo y volvé a activarlo con el teléfono nuevo.' },
    { title: 'Si perdés el teléfono y los códigos', text: <LostAccess /> },
  ],
};
