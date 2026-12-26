/**
 * Política de contraseñas de MiClub (la misma para quien acepta una invitación y para el
 * reseteo): entre 10 y 128 caracteres y fuera de una lista corta de contraseñas triviales.
 * El hash lo hace la librería de identidad (scrypt).
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const TRIVIAL = new Set([
  '1234567890', '12345678910', '0123456789', 'contraseña', 'contrasena1', 'contraseña1', 'password12', 'password123',
  'passw0rd123', 'qwertyuiop', 'qwerty12345', 'abcdefghij', 'miclub1234', 'miclub12345', 'argentina1', 'argentina123',
  'boca123456', 'riverplate', 'iloveyou123', '1q2w3e4r5t', '0000000000', '1111111111',
]);

/** Devuelve el motivo para mostrarle a la persona, o null si la contraseña sirve. */
export function passwordProblem(password: unknown, email?: string): string | null {
  if (typeof password !== 'string') return 'Elegí una contraseña.';
  if (password.length < PASSWORD_MIN) return `La contraseña tiene que tener al menos ${PASSWORD_MIN} caracteres.`;
  if (password.length > PASSWORD_MAX) return `La contraseña puede tener hasta ${PASSWORD_MAX} caracteres.`;
  const lower = password.toLowerCase();
  if (TRIVIAL.has(lower) || /^(.)\1+$/.test(password)) return 'Esa contraseña es muy fácil de adivinar. Elegí otra.';
  if (email && lower === email.toLowerCase()) return 'La contraseña no puede ser tu email.';
  return null;
}
