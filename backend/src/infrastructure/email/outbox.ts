import type { Pool } from 'pg';
import type { Mailer } from './mailer';

/** Guarda el mail en `auth.email_outbox`. No sale ningún mail. */
export function createOutboxMailer(pool: Pick<Pool, 'query'>): Mailer {
  return {
    available: true,
    exposesLinks: true,
    async send(m) {
      await pool.query(
        `INSERT INTO email_outbox (kind, to_email, subject, body, link, organization_id, invitation_id, created_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [m.kind, m.to.toLowerCase(), m.subject, m.body, m.link, m.organizationId ?? null, m.invitationId ?? null,
          m.createdByUserId ?? null, m.expiresAt ?? null],
      );
    },
  };
}
