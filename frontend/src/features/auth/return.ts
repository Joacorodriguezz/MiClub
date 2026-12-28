/**
 * Adónde volver después de ingresar. Solo una pantalla de la propia app: una dirección
 * externa (`//otro.com`, `/\otro.com`, `https://…`) se ignora, así el link de ingreso no
 * sirve para mandar a la gente a otro sitio.
 */
export function safeReturn(value: string | null): string | null {
  return value && /^\/(?![/\\])/.test(value) ? value : null;
}
