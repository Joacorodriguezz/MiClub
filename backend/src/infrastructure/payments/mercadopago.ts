import { createHash, createHmac } from 'node:crypto';
import { safeEqual } from '../crypto/crypto';
import { MERCADO_PAGO } from './info';
import {
  type NotificationRequest, type PaymentProvider, ProviderAuthError, ProviderError, type ProviderNotification,
  type ProviderPayment, type ProviderTokens,
} from './provider';

const API = 'https://api.mercadopago.com';
const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 50;
const MAX_PAGES = 100;

type Json = Record<string, unknown>;

const toCents = (value: unknown): bigint => {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) throw new ProviderError('Mercado Pago devolvió un monto inválido');
  return BigInt(Math.round(amount * 100));
};

export function mapPayment(raw: Json): ProviderPayment {
  const status = String(raw.status);
  const date = new Date(String(raw.date_approved ?? raw.date_created));
  if (raw.id === undefined || Number.isNaN(date.getTime())) {
    throw new ProviderError('Mercado Pago devolvió un pago con un formato inesperado');
  }
  return {
    id: String(raw.id),
    status: status === 'approved' ? 'APPROVED' : status === 'refunded' || status === 'charged_back' ? 'REVERSED' : 'OTHER',
    amountCents: toCents(raw.transaction_amount),
    refundedCents: toCents(raw.transaction_amount_refunded),
    currency: String(raw.currency_id),
    paidAt: date,
    approvedAt: raw.date_approved ? new Date(String(raw.date_approved)) : null,
    externalReference: typeof raw.external_reference === 'string' && raw.external_reference ? raw.external_reference : null,
  };
}

/** Las partes de `x-signature`. Null si alguna clave se repite: firma y entrega leerían distinto. */
function signatureParts(signature: string): Map<string, string> | null {
  const parts = new Map<string, string>();
  for (const part of signature.split(',')) {
    const [key = '', ...value] = part.split('=');
    if (parts.has(key.trim())) return null;
    parts.set(key.trim(), value.join('=').trim());
  }
  return parts;
}

/**
 * Firma de los avisos: HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
 * con la clave secreta del webhook.
 */
export function verifySignature(
  secret: string,
  { signature, requestId, resourceId }: { signature: string; requestId: string; resourceId: string },
): boolean {
  const parts = signatureParts(signature);
  const ts = parts?.get('ts');
  const v1 = parts?.get('v1');
  if (!ts || !v1) return false;
  const manifest = `id:${resourceId.toLowerCase()};${requestId ? `request-id:${requestId};` : ''}ts:${ts};`;
  return safeEqual(createHmac('sha256', secret).update(manifest).digest(), Buffer.from(v1, 'hex'));
}

/** El aviso trae el recurso en la query (`data.id`) o en el cuerpo; la cuenta, en `user_id`. */
export function readNotification(secret: string, { query, body, header }: NotificationRequest): ProviderNotification {
  const data = (typeof body.data === 'object' && body.data !== null ? body.data : {}) as Json;
  const resourceId = String(query['data.id'] ?? data.id ?? '');
  if (!/^[\w-]{1,64}$/.test(resourceId)) return { kind: 'invalid' };
  const signature = header('x-signature') ?? '';
  const requestId = header('x-request-id') ?? '';
  const valid = verifySignature(secret, { signature, requestId, resourceId });
  if (!valid) return { kind: 'forged' };
  const topic = String(body.type ?? query.type ?? '').slice(0, 50);
  if (topic !== 'payment') return { kind: 'ignored' };
  return {
    kind: 'payment', topic, resourceId, accountId: String(body.user_id ?? ''),
    // Solo lo firmado distingue una entrega: `body.id` lo puede cambiar quien repita el aviso.
    eventKey: `${requestId}:${signatureParts(signature)?.get('ts')}:${resourceId.toLowerCase()}`.slice(0, 200),
  };
}

/** Null si faltan las credenciales de la aplicación. */
export function createMercadoPago(
  env: NodeJS.ProcessEnv,
  redirectUri: string,
  fetcher: typeof fetch = fetch,
): PaymentProvider | null {
  const clientId = env.MP_CLIENT_ID?.trim();
  const clientSecret = env.MP_CLIENT_SECRET?.trim();
  const webhookSecret = env.MP_WEBHOOK_SECRET?.trim();
  const apiUrl = env.PUBLIC_API_URL?.trim().replace(/\/+$/, '');
  if (!clientId || !clientSecret || !webhookSecret || !apiUrl) return null;

  async function call(path: string, init: { token?: string; body?: Json; idempotencyKey?: string } = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetcher(`${API}${path}`, {
        method: init.body ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
          ...(init.idempotencyKey ? { 'X-Idempotency-Key': init.idempotencyKey } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ProviderError('Mercado Pago no respondió');
    }
    if (response.status === 401) throw new ProviderAuthError('Mercado Pago rechazó el acceso');
    return response;
  }

  async function json(response: Response, what: string): Promise<Json> {
    // El cuerpo del error puede traer datos de la cuenta: solo se informa el status.
    if (!response.ok) throw new ProviderError(`Mercado Pago respondió ${response.status} al ${what}`);
    return (await response.json()) as Json;
  }

  async function requestTokens(grant: Json): Promise<ProviderTokens> {
    const response = await call('/oauth/token', {
      body: { client_id: clientId, client_secret: clientSecret, ...grant },
    });
    // Un código o refresh token inválido vuelve como 400 invalid_grant.
    if (response.status === 400) throw new ProviderAuthError('Mercado Pago rechazó la autorización');
    const raw = await json(response, 'conectar la cuenta');
    if (typeof raw.access_token !== 'string' || raw.user_id === undefined) {
      throw new ProviderError('Mercado Pago no devolvió las credenciales de la cuenta');
    }
    return {
      providerUserId: String(raw.user_id),
      accessToken: raw.access_token,
      refreshToken: typeof raw.refresh_token === 'string' ? raw.refresh_token : null,
      expiresAt: new Date(Date.now() + Number(raw.expires_in ?? 15_552_000) * 1000),
    };
  }

  return {
    ...MERCADO_PAGO,
    capabilities: { notifications: true, reconciliation: true },
    // El token dura 180 días.
    refreshBeforeMs: 15 * 24 * 3600_000,
    authorizationUrl(state, codeVerifier) {
      const query = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        platform_id: 'mp',
        state,
        redirect_uri: redirectUri,
        code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
        code_challenge_method: 'S256',
      });
      return `https://auth.mercadopago.com/authorization?${query}`;
    },
    exchangeCode: (code, codeVerifier) =>
      requestTokens({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier }),
    refresh: (refreshToken) => requestTokens({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    async createCheckout(token, request) {
      const raw = await json(
        await call('/checkout/preferences', {
          token,
          idempotencyKey: request.intentId,
          body: {
            items: [
              {
                id: request.intentId,
                title: request.title,
                quantity: 1,
                currency_id: 'ARS',
                unit_price: Number(request.amountCents) / 100,
              },
            ],
            external_reference: request.intentId,
            notification_url: `${apiUrl}/api/v1/webhooks/${MERCADO_PAGO.webhookSlug}`,
            back_urls: { success: request.returnUrl, pending: request.returnUrl, failure: request.returnUrl },
            // auto_return exige una URL pública https: en local se vuelve con el botón.
            ...(request.returnUrl.startsWith('https://') ? { auto_return: 'approved' } : {}),
            expires: true,
            expiration_date_to: request.expiresAt.toISOString(),
          },
        }),
        'crear el pago',
      );
      if (typeof raw.id !== 'string' || typeof raw.init_point !== 'string') {
        throw new ProviderError('Mercado Pago no devolvió el link de pago');
      }
      return { id: raw.id, url: raw.init_point };
    },
    async getPayment(token, paymentId) {
      const response = await call(`/v1/payments/${encodeURIComponent(paymentId)}`, { token });
      return response.status === 404 ? null : mapPayment(await json(response, 'consultar el pago'));
    },
    async listPayments(token, since) {
      const payments: ProviderPayment[] = [];
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = new URLSearchParams({
          sort: 'date_last_updated',
          criteria: 'asc',
          range: 'date_last_updated',
          begin_date: since.toISOString(),
          end_date: 'NOW',
          limit: String(PAGE_SIZE),
          offset: String(page * PAGE_SIZE),
        });
        const raw = await json(await call(`/v1/payments/search?${query}`, { token }), 'buscar los pagos');
        const results = Array.isArray(raw.results) ? (raw.results as Json[]) : [];
        payments.push(...results.map(mapPayment));
        if (results.length < PAGE_SIZE) return payments;
      }
      throw new ProviderError('Demasiados pagos para reconciliar en una sola pasada');
    },
    readNotification: (input) => readNotification(webhookSecret, input),
  };
}
