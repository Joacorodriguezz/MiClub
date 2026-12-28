import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app';

describe('GET /health', () => {
  it('responde 200 con status ok, uptime y timestamp', async () => {
    const app = createApp();
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(typeof response.body.uptime).toBe('number');
    expect(typeof response.body.timestamp).toBe('string');
    expect(Number.isNaN(Date.parse(response.body.timestamp))).toBe(false);
  });
});

describe('GET /api/health: modo demo', () => {
  it('dice demo solo con las tres variables del modo demo', async () => {
    const app = createApp();
    const demo = async () => (await request(app).get('/api/health')).body.demo;
    expect(await demo()).toBe(false);
    vi.stubEnv('NODE_ENV', 'staging');
    vi.stubEnv('MAIL_TRANSPORT', 'outbox');
    expect(await demo()).toBe(false);
    vi.stubEnv('PAYMENTS_PROVIDER', 'fake');
    expect(await demo()).toBe(true);
    vi.unstubAllEnvs();
  });
});
