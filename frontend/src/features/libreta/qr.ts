import qrcode from 'qrcode-generator';

/**
 * Dirección que lleva el QR del carnet, para leerlo con la cámara del teléfono. Tiene solo el código aleatorio del
 * socio: sin nombre ni club. Quien no es del equipo no averigua nada al abrirla.
 */
export const cardUrl = (origin: string, code: string) => `${origin}/c/${code.replaceAll('-', '')}`;

export function qrPath(text: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
}
