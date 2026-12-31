/**
 * Contrato de un medio de cobro (ADR 0003). Un proveedor nuevo es un adaptador que cumple esta
 * interfaz más su alta en `registry.ts`; el ledger y las rutas no cambian.
 *
 * El proveedor no escribe en la base ni decide nada sobre la plata: crea el cobro por el monto que
 * calculó el servidor, reconoce sus avisos y responde cómo está un pago (la fuente de verdad).
 */

export interface ProviderInfo {
  /** Se guarda en la base: no se cambia nunca. */
  id: string;
  displayName: string;
  /** La referencia del pago en el ledger es `<referencePrefix>:<id externo>`. No se cambia nunca. */
  referencePrefix: string;
  /** Los avisos llegan a `/api/v1/webhooks/<webhookSlug>`. */
  webhookSlug: string;
}

export interface ProviderCapabilities {
  /** Manda avisos cuando cambia un pago. */
  notifications: boolean;
  /** Puede listar los pagos recientes, para recuperar los avisos que no llegaron. */
  reconciliation: boolean;
}

export interface ProviderTokens {
  /** Identifica la cuenta del club en el proveedor. */
  providerUserId: string;
  accessToken: string;
  /** Lo que el adaptador necesite para renovar el acceso. Se guarda cifrado y no se interpreta. */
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
  /** Cuándo lo aprobó el proveedor; null si no lo informa. Define si conserva un precio congelado. */
  approvedAt: Date | null;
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

/** De quién es el cobro, por si el adaptador lo necesita (p. ej. para la URL de avisos). */
export interface ProviderContext {
  organizationId: string;
  /** La cuenta del club en el proveedor (`providerUserId`). */
  accountId: string;
}

export interface NotificationRequest {
  query: Record<string, unknown>;
  body: Record<string, unknown>;
  header(name: string): string | undefined;
}

export type ProviderNotification =
  /** No se entiende: 400. */
  | { kind: 'invalid' }
  /** No demuestra venir del proveedor: 401. */
  | { kind: 'forged' }
  /** Auténtico, pero de un tema que no interesa: 200 y nada más. */
  | { kind: 'ignored' }
  /** «Mirá este pago»: el estado se consulta con `getPayment`, nunca se toma del aviso. */
  | { kind: 'payment'; accountId: string; resourceId: string; eventKey: string; topic: string };

export interface PaymentProvider extends ProviderInfo {
  capabilities: ProviderCapabilities;
  /** El acceso se renueva cuando le queda menos que esto. */
  refreshBeforeMs: number;
  /** Conectar la cuenta del club: el proveedor vuelve al frontend con `code` y `state`. */
  authorizationUrl(state: string, codeVerifier: string): string;
  exchangeCode(code: string, codeVerifier: string): Promise<ProviderTokens>;
  refresh(refreshToken: string): Promise<ProviderTokens>;
  createCheckout(accessToken: string, request: CheckoutRequest, context: ProviderContext): Promise<{ id: string; url: string }>;
  /** Null si el pago no existe o no es de esta cuenta. */
  getPayment(accessToken: string, paymentId: string, context: ProviderContext): Promise<ProviderPayment | null>;
  /** Pagos con cambios desde `since`. Solo se llama si `capabilities.reconciliation`. */
  listPayments(accessToken: string, since: Date, context: ProviderContext): Promise<ProviderPayment[]>;
  readNotification(input: NotificationRequest): ProviderNotification;
}

/** El token venció o el club revocó el acceso. */
export class ProviderAuthError extends Error {}
/** El proveedor falló o respondió algo inesperado. Se puede reintentar. */
export class ProviderError extends Error {}
