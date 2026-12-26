/** Puerto de cobro online. Mercado Pago es la única implementación (docs/04). */

export interface ProviderTokens {
  providerUserId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
}

export interface ProviderPayment {
  id: string;
  /** REVERSED: devolución total o contracargo. OTHER: pendiente, rechazado, cancelado. */
  status: 'APPROVED' | 'REVERSED' | 'OTHER';
  amountCents: bigint;
  refundedCents: bigint;
  currency: string;
  paidAt: Date;
  externalReference: string | null;
}

export interface CheckoutRequest {
  /** Viaja como referencia externa y vuelve en el pago. */
  intentId: string;
  title: string;
  amountCents: bigint;
  returnUrl: string;
  expiresAt: Date;
}

export interface PaymentProvider {
  authorizationUrl(state: string, codeVerifier: string): string;
  exchangeCode(code: string, codeVerifier: string): Promise<ProviderTokens>;
  refresh(refreshToken: string): Promise<ProviderTokens>;
  createCheckout(accessToken: string, request: CheckoutRequest): Promise<{ id: string; url: string }>;
  /** Null si el pago no existe o no es de esta cuenta. */
  getPayment(accessToken: string, paymentId: string): Promise<ProviderPayment | null>;
  /** Pagos con cambios desde `since`. */
  listPayments(accessToken: string, since: Date): Promise<ProviderPayment[]>;
  /** La firma del aviso es del proveedor. */
  verifyNotification(input: { signature: string; requestId: string; resourceId: string }): boolean;
}

/** El token venció o el club revocó el acceso. */
export class ProviderAuthError extends Error {}
/** El proveedor falló o respondió algo inesperado. Se puede reintentar. */
export class ProviderError extends Error {}
