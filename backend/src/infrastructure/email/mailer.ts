import { HttpError } from '../../shared/errors/http-error';

/**
 * Puerto de envío de mails. La API arma el mensaje (con el link ya hecho) y un transporte
 * lo entrega. Hoy hay uno: `outbox`, que NO envía nada: guarda el mensaje y su link en la
 * base para que se vea y se copie desde la app (desarrollo y demo, con datos inventados).
 * Un transporte real (SMTP o API de un proveedor) se agrega acá sin tocar el flujo.
 *
 * El `outbox` solo se usa con `MAIL_TRANSPORT=outbox` EXPLÍCITO: nunca por falta de configuración.
 * Sin transporte, los mails no salen (`createUnavailableMailer`) y las invitaciones responden 503.
 */
export type MailKind = 'password-reset' | 'invitation-staff' | 'invitation-member' | 'security-alert';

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
  /** false: no hay transporte configurado y `send` falla. Las invitaciones lo consultan antes de crear nada. */
  readonly available: boolean;
  /** `outbox` guarda el link y la app puede mostrárselo a quien invitó. Un transporte real, no. */
  readonly exposesLinks: boolean;
  send(message: MailMessage): Promise<void>;
}

export type MailTransportName = 'outbox';

/** El transporte pedido por `MAIL_TRANSPORT`, o null si falta o no existe (no hay un valor por defecto). */
export function readMailTransport(env: NodeJS.ProcessEnv): MailTransportName | null {
  return env.MAIL_TRANSPORT?.trim().toLowerCase() === 'outbox' ? 'outbox' : null;
}

/** Sin transporte configurado: no se guarda ni se manda nada, y `send` falla con un 503 claro. */
export function createUnavailableMailer(): Mailer {
  return {
    available: false,
    exposesLinks: false,
    async send() {
      throw new HttpError(503, 'El envío de mails no está configurado en este entorno');
    },
  };
}
