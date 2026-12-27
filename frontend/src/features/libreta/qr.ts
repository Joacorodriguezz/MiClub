import qrcode from 'qrcode-generator';

/**
 * QR del carnet. Lleva solo el código aleatorio del socio: sin nombre, sin club y sin dirección web, así que quien lo
 * lea con cualquier cámara no aprende nada. En mayúsculas y sin guiones entra en modo alfanumérico y queda menos denso.
 */
export const cardPayload = (code: string) => code.replaceAll('-', '').toUpperCase();

export function qrPath(code: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(cardPayload(code), 'Alphanumeric');
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
}
