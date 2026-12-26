/**
 * Puerto de envío de mails. La API arma el mensaje (con el link ya hecho) y un transporte
 * lo entrega. Hoy hay uno: `outbox`, que NO envía nada: guarda el mensaje y su link en la
 * base para que se vea y se copie desde la app (desarrollo y demo, con datos inventados).
 * Un transporte real (SMTP o API de un proveedor) se agrega acá sin tocar el flujo.
 */
export type MailKind = 'password-reset' | 'invitation-staff' | 'invitation-member';

export interface MailMessage {
  kind: MailKind;
  to: string;
  subject: string;
  /** Texto plano. Incluye el link. */
  body: string;
  /** El link de un solo uso, aparte, para mostrarlo en la app cuando el transporte lo permite. */
  link: string;
  expiresAt?: Date;
  /** Club e invitación a los que pertenece, y `users.id` de quien la creó. */
  organizationId?: string;
  invitationId?: string;
  createdByUserId?: string;
}

export interface Mailer {
  /** `outbox` guarda el link y la app puede mostrárselo a quien invitó. Un transporte real, no. */
  readonly exposesLinks: boolean;
  send(message: MailMessage): Promise<void>;
}

export type MailTransportName = 'outbox';

export function readMailTransport(env: NodeJS.ProcessEnv): MailTransportName {
  const name = (env.MAIL_TRANSPORT?.trim() || 'outbox').toLowerCase();
  if (name !== 'outbox') {
    throw new Error(`MAIL_TRANSPORT "${name}" no está implementado. Por ahora solo existe "outbox" (solo desarrollo).`);
  }
  return name;
}
