/** `SUPPORT_CONTACT`: a quién escribir cuando alguien perdió el acceso (mail, teléfono o URL). Sin valor por defecto. */
export function readSupportContact(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.SUPPORT_CONTACT?.trim().slice(0, 200) || null;
}

export function supportInfo(env: NodeJS.ProcessEnv = process.env): { contact: string | null; message: string } {
  const contact = readSupportContact(env);
  return { contact, message: contact ? `Escribí a ${contact}.` : 'Pedile ayuda al administrador de tu club.' };
}
