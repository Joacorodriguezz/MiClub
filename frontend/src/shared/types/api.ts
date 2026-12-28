/** Formas que devuelve la API. Los montos son enteros de centavos. */
export type Role = 'OWNER' | 'ADMIN';
export interface Club { id: string; name: string; role: Role; color: string | null }

export interface AccountRow {
  id: string; name: string; phone: string | null; debtCents: number; overdueCents: number; creditCents: number;
  oldestDueDate: string | null; peopleCount: number;
}
export interface Person {
  id: string; firstName: string; lastName: string; dni: string | null; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
  categoryId: string; categoryName: string; birthDate: string | null; joinedOn: string; leftOn: string | null;
}
export interface Account { id: string; name: string; phone: string | null; email: string | null; people: Person[] }
export interface Category {
  id: string; name: string; peopleCount: number; currentPriceCents: number | null;
  prices: { id: string; amountCents: number; validFrom: string }[];
}
export interface Period { id: string; year: number; month: number; dueDate: string; status: 'OPEN' | 'ISSUED' | 'CLOSED' }
export interface FeePreview {
  items: { accountId: string; accountName: string; amountCents: number; concept: string }[];
  totalCents: number; alreadyIssuedCount: number; exemptCount: number; joinedLaterCount: number; categoriesWithoutPrice: string[];
}
export interface Statement {
  status: 'UP_TO_DATE' | 'IN_ARREARS';
  totals: { debtCents: number; creditCents: number; overdueCents: number };
  charges: {
    id: string; concept: string; dueDate: string; amountCents: number; adjustedCents: number; paidCents: number;
    outstandingCents: number; overdue: boolean; status: 'PENDING' | 'PARTIAL' | 'PAID' | 'VOIDED' | 'WAIVED';
    adjustments: { type: 'VOID' | 'DISCOUNT'; amountCents: number; reason: string }[];
  }[];
  payments: {
    id: string; amountCents: number; appliedCents: number; method: 'CASH' | 'TRANSFER' | 'MERCADO_PAGO' | 'OTHER';
    paidAt: string; externalReference: string | null; reversal: { reason: string } | null;
  }[];
}
export interface Dashboard {
  period: { year: number; month: number; billedCents: number; collectedCents: number } | null;
  receivedThisMonthCents: number; debtCents: number; overdueCents: number; accountsInArrears: number;
  accountsCount: number; activePeople: number;
}
export interface CollectionMessage {
  accountId: string; accountName: string; debtCents: number; overdueCents: number; link: string | null;
  message: string; whatsappUrl: string | null;
}
export interface Transfer {
  id: string; description: string; amountCents: number; occurredOn: string;
  suggestion: {
    source: 'alias' | 'ai' | 'rules' | 'manual'; accountId: string | null; confidence: 'high' | 'medium' | 'low' | null;
    reason: string; candidates: { accountId: string; name: string; debtCents: number; exactDebt: boolean }[];
  } | null;
}
export interface ImportPlan {
  sheet: number; headerRow: number; columns: { index: number; field: string; confidence: 'high' | 'medium' | 'low' }[];
  nameOrder: 'LAST_FIRST' | 'FIRST_LAST'; categories: { from: string; to: string }[]; discardRows: { row: number; reason: string }[];
}
export interface ImportBatch {
  id: string; fileName: string; status: 'ANALYZING' | 'READY' | 'CONFIRMED'; plan: ImportPlan; planSource: 'ai' | 'rules';
  notice: string | null; problem: string | null; sheets: { name: string; rowCount: number; head: string[][] }[];
  report: { people: number; accounts: number; newCategories: string[]; excludedByUser: number; discarded: { row: number; reason: string }[] } | null;
  preview: {
    people: {
      row: number; firstName: string; lastName: string; dni: string | null; birthDate: string | null; category: string;
      phone: string | null; email: string | null; group: number; warnings: string[];
    }[];
    groups: { name: string; rows: number[]; reason: string | null }[];
    discarded: { row: number; reason: string; content: string }[];
    categories: { name: string; count: number }[];
  } | null;
}
export interface MercadoPago {
  available: boolean; status: 'NOT_CONNECTED' | 'CONNECTED' | 'REVOKED'; providerUserId: string | null;
  lastReconciliation: {
    at: string; checkedCount: number; createdCount: number;
    discrepancies: { reference: string; amountCents: number; detail: string }[];
  } | null;
}
export interface PublicStatement {
  organizationName: string; organizationColor: string | null; accountName: string; canPayOnline: boolean; debtCents: number;
  /** Estado del pago con el que se vuelve de Mercado Pago. Null si no se preguntó por uno. */
  paymentStatus: 'PAID' | 'PENDING' | null;
  charges: { id: string; concept: string; dueDate: string; overdue: boolean; outstandingCents: number }[];
}
export interface Receipt {
  id: string; organizationName: string; accountId: string; accountName: string; amountCents: number;
  method: Statement['payments'][number]['method']; paidAt: string; externalReference: string | null;
  reversal: { reason: string } | null; applied: { concept: string; amountCents: number }[];
}

/** Cuenta del socio (`/me/...`): solo lo suyo. */
export interface MemberClub { id: string; name: string; color: string | null }
export interface MemberAccount {
  id: string; name: string; status: 'UP_TO_DATE' | 'IN_ARREARS'; debtCents: number; overdueCents: number; creditCents: number;
  people: { id: string; firstName: string; lastName: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' }[];
}
export interface MemberCharge {
  id: string; concept: string; dueDate: string; amountCents: number; adjustedCents: number; paidCents: number;
  outstandingCents: number; overdue: boolean; status: 'PENDING' | 'PARTIAL' | 'PAID' | 'VOIDED' | 'WAIVED';
}
export interface MemberPayment {
  id: string; amountCents: number; appliedCents: number; method: 'CASH' | 'TRANSFER' | 'MERCADO_PAGO' | 'OTHER';
  paidAt: string; externalReference: string | null; reversal: { reason: string } | null;
}
export interface Invitation { id: string; email: string; expiresAt: string; role?: Role; relation?: string; permissions?: string[] }
export interface InvitationCreated { id: string; email: string; expiresAt: string; link: string | null }
