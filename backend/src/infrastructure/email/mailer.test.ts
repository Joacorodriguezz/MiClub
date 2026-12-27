import { describe, expect, it } from 'vitest';
import { createUnavailableMailer, readMailTransport } from './mailer';

describe('readMailTransport', () => {
  it('el outbox solo existe con MAIL_TRANSPORT=outbox explícito', () => {
    expect(readMailTransport({ MAIL_TRANSPORT: 'outbox' })).toBe('outbox');
    expect(readMailTransport({ MAIL_TRANSPORT: ' OUTBOX ' })).toBe('outbox');
  });

  it('sin configurar, vacío o desconocido no hay transporte (nunca cae al outbox)', () => {
    for (const MAIL_TRANSPORT of [undefined, '', '  ', 'smtp', 'outbox2']) {
      expect(readMailTransport({ MAIL_TRANSPORT }), String(MAIL_TRANSPORT)).toBeNull();
    }
    expect(readMailTransport({})).toBeNull();
  });
});

describe('createUnavailableMailer', () => {
  it('no guarda ni muestra links y falla con un 503', async () => {
    const mailer = createUnavailableMailer();
    expect(mailer.available).toBe(false);
    expect(mailer.exposesLinks).toBe(false);
    await expect(mailer.send({ kind: 'password-reset', to: 'a@b.c', subject: 's', body: 'b', link: 'l' })).rejects.toMatchObject({ status: 503 });
  });
});
