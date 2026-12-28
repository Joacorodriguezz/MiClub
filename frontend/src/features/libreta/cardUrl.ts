/**
 * Dirección que lleva el QR del carnet, para leerlo con la cámara del teléfono. Tiene solo el código aleatorio del
 * socio: sin nombre ni club. Quien no es del equipo no averigua nada al abrirla.
 */
export const cardUrl = (origin: string, code: string) => `${origin}/c/${code.replaceAll('-', '')}`;
