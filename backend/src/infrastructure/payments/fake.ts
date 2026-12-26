import type { PaymentProvider } from './provider';

/**
 * Proveedor de cobro SIMULADO para el entorno local (`PAYMENTS_PROVIDER=fake`). No habla con
 * ningún servicio: el checkout es una página del propio frontend que explica que es un
 * simulador y no registra ningún pago. Sirve para recorrer el flujo "iniciar el pago" sin
 * credenciales de Mercado Pago. La API se niega a arrancar en producción con él.
 */
export function createFakePayments(frontendUrl: string): PaymentProvider {
  const never = () => new Date(Date.now() + 365 * 24 * 3600_000);
  return {
    authorizationUrl: (state) => `${frontendUrl}/pago-simulado?conectar=${encodeURIComponent(state)}`,
    exchangeCode: async () => ({ providerUserId: 'fake-provider-user', accessToken: 'fake', refreshToken: null, expiresAt: never() }),
    refresh: async () => ({ providerUserId: 'fake-provider-user', accessToken: 'fake', refreshToken: null, expiresAt: never() }),
    createCheckout: async (_token, request) => ({
      id: `fake-${request.intentId}`,
      url: `${frontendUrl}/pago-simulado?ref=${request.intentId}&monto=${request.amountCents}&volver=${encodeURIComponent(request.returnUrl)}`,
    }),
    getPayment: async () => null,
    listPayments: async () => [],
    verifyNotification: () => false,
  };
}
