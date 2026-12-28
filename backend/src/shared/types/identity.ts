import type { Mailer } from '../../infrastructure/email/mailer';

/**
 * Lo que el resto de la API necesita de la identidad (Better Auth) sin conocer la
 * librería: alta de cuentas desde una invitación, límites de intentos y el link
 * que quedó en el outbox. Vive en `shared` para que los módulos de negocio no dependan
 * de `modules/auth`.
 */
export interface IdentityPort {
  mailer: Mailer;
  /** Alta de una cuenta. El registro público está cerrado: solo se crea desde una invitación o el seed. */
  createUser(input: { email: string; password: string; name: string }): Promise<{ id: string }>;
  /** Id de identidad de un mail, o null. Solo se usa con un mail que ya trae una invitación vigente. */
  findUserIdByEmail(email: string): Promise<string | null>;
  /** Cuenta un intento. false = se pasó del tope. El contador está en la base. */
  hit(key: string, windowSeconds: number, max: number): Promise<boolean>;
  /** Último link guardado en el outbox para esa invitación, de ese club y de ese autor. */
  readInvitationLink(input: { invitationId: string; organizationId: string; createdByUserId: string }): Promise<
    { link: string; expiresAt: Date | null } | null
  >;
}
