import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { originGuard } from './origin-guard';

const app = express();
app.use(originGuard(['http://localhost:5180/', 'https://app.miclub.example']));
app.all('/x', (_req, res) => res.json({ ok: true }));

describe('originGuard', () => {
  it('deja pasar lo que no cambia estado, venga de donde venga', async () => {
    expect((await request(app).get('/x').set('Origin', 'https://malo.example')).status).toBe(200);
  });

  it('rechaza un POST de otro origen, de origen "null" y de otro puerto', async () => {
    for (const origin of ['https://malo.example', 'null', 'http://localhost:5181', 'https://app.miclub.example.malo.example']) {
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        expect((await request(app)[method]('/x').set('Origin', origin)).status, `${method} ${origin}`).toBe(403);
      }
    }
  });

  it('acepta los orígenes de confianza (sin importar barra final ni mayúsculas)', async () => {
    for (const origin of ['http://localhost:5180', 'https://APP.miclub.example']) {
      expect((await request(app).post('/x').set('Origin', origin)).status, origin).toBe(200);
    }
  });

  it('sin Origin pasa un cliente que no es navegador, pero no un pedido entre sitios', async () => {
    expect((await request(app).post('/x')).status).toBe(200);
    expect((await request(app).post('/x').set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
    expect((await request(app).post('/x').set('Sec-Fetch-Site', 'same-origin')).status).toBe(200);
  });
});
