import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';

describe('GET /api/v1/public/support (público)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('dice a quién escribir cuando está configurado', async () => {
    vi.stubEnv('SUPPORT_CONTACT', ' soporte@ejemplo.test ');
    const res = await request(createApp()).get('/api/v1/public/support').expect(200);
    expect(res.body).toEqual({ contact: 'soporte@ejemplo.test', message: 'Escribí a soporte@ejemplo.test.' });
  });

  it('sin configurar, manda al administrador del club', async () => {
    vi.stubEnv('SUPPORT_CONTACT', '');
    const res = await request(createApp()).get('/api/v1/public/support').expect(200);
    expect(res.body).toEqual({ contact: null, message: 'Pedile ayuda al administrador de tu club.' });
  });
});
