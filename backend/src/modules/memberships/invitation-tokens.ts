import { createHash, randomBytes } from 'node:crypto';

/** Las invitaciones duran 7 días y sirven una sola vez. */
export const INVITATION_DAYS = 7;

/** 256 bits aleatorios. El token solo viaja en el link; en la base queda su SHA-256. */
export function newInvitationToken(): { token: string; hash: Buffer; expiresAt: Date } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashInvitationToken(token), expiresAt: new Date(Date.now() + INVITATION_DAYS * 24 * 3600_000) };
}

export function hashInvitationToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * El token va en el fragmento (`#`) del link: el navegador no lo manda en ningún pedido,
 * así que no queda en logs de la API, del hosting ni en el `Referer`.
 */
export function invitationLink(frontendUrl: string, token: string): string {
  return `${frontendUrl.replace(/\/+$/, '')}/invitacion#${token}`;
}
