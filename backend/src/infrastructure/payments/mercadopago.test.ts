import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createMercadoPago, mapPayment, readNotification, verifySignature } from './mercadopago';
import { ProviderAuthError, ProviderError } from './provider';

const ctx = { organizationId: 'o', accountId: '1' };
const env = { MP_CLIENT_ID: '1', MP_CLIENT_SECRET: 's', MP_WEBHOOK_SECRET: 'w', PUBLIC_API_URL: 'https://api.test' };
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('Mercado Pago', () => {
  it('rechaza una firma con claves repetidas', () => {
    const v1 = createHmac('sha256', 'w').update('id:55;request-id:r1;ts:170;').digest('hex');
    for (const signature of [`ts=zzz,ts=170,v1=${v1}`, `ts=170,v1=${v1},v1=${v1}`, `ts=170, ts =170,v1=${v1}`]) {
      const notice = readNotification('w', {
        query: { 'data.id': '55' }, body: { type: 'payment', user_id: 7 },
        header: (name) => ({ 'x-signature': signature, 'x-request-id': 'r1' })[name],
      });
      expect(notice.kind).toBe('forged');
    }
  });

  it('la entrega se identifica por lo firmado, no por el cuerpo', () => {
    const v1 = createHmac('sha256', 'w').update('id:55;request-id:r1;ts:170;').digest('hex');
    const key = (body: Record<string, unknown>) => {
      const notice = readNotification('w', {
        query: { 'data.id': '55' }, body: { type: 'payment', user_id: 7, ...body },
        header: (name) => ({ 'x-signature': `ts=170,v1=${v1}`, 'x-request-id': 'r1' })[name],
      });
      return notice.kind === 'payment' ? notice.eventKey : notice.kind;
    };
    expect(key({ id: 1, action: 'payment.created' })).toBe('r1:170:55');
    expect(key({ id: 2, action: 'otra' })).toBe('r1:170:55');
  });

  it('sin credenciales queda desactivado', () => {
    expect(createMercadoPago({}, 'https://f.test')).toBeNull();
  });
  it('convierte montos a centavos sin error de redondeo y traduce estados', () => {
    const base = { id: 9, transaction_amount: 1234.56, currency_id: 'ARS', date_approved: '2026-12-01T10:00:00.000-03:00' };
    expect(mapPayment({ ...base, status: 'approved' })).toMatchObject({ id: '9', status: 'APPROVED', amountCents: 123456n });
    expect(mapPayment({ ...base, status: 'charged_back' }).status).toBe('REVERSED');
    expect(mapPayment({ ...base, status: 'in_process' }).status).toBe('OTHER');
  });
  it('valida la firma y rechaza la de otro recurso', () => {
    const v1 = createHmac('sha256', 'w').update('id:55;request-id:r1;ts:170;').digest('hex');
    const signature = `ts=170,v1=${v1}`;
    expect(verifySignature('w', { signature, requestId: 'r1', resourceId: '55' })).toBe(true);
    expect(verifySignature('w', { signature, requestId: 'r1', resourceId: '56' })).toBe(false);
    expect(verifySignature('w', { signature: 'ts=170', requestId: 'r1', resourceId: '55' })).toBe(false);
  });
  it('distingue acceso revocado, pago inexistente y falla del proveedor', async () => {
    const mp = (status: number) => createMercadoPago(env, 'https://f.test', reply(status, {}))!;
    await expect(mp(401).getPayment('t', '1', ctx)).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(mp(404).getPayment('t', '1', ctx)).resolves.toBeNull();
    await expect(mp(500).getPayment('t', '1', ctx)).rejects.toBeInstanceOf(ProviderError);
  });
  it('crea la preferencia con la referencia del intento y sin comisión', async () => {
    const fetcher = reply(201, { id: 'pref', init_point: 'https://mp.test/x' });
    const checkout = await createMercadoPago(env, 'https://f.test', fetcher)!.createCheckout('tok', {
      intentId: 'abc', title: 'Cuota', amountCents: 1500050n, returnUrl: 'https://f.test/pagar/x', expiresAt: new Date(),
    }, { organizationId: 'o', accountId: '1' });
    expect(checkout).toEqual({ id: 'pref', url: 'https://mp.test/x' });
    const [, init] = fetcher.mock.calls[0] as unknown as [string, { body: string }];
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ external_reference: 'abc', items: [{ unit_price: 15000.5, quantity: 1 }] });
    expect(body).not.toHaveProperty('marketplace_fee');
  });
});
