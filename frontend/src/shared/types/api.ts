/** Formas que devuelve la API. Los montos son enteros de centavos. */
export type Role = 'OWNER' | 'ADMIN';
export interface Club { id: string; name: string; role: Role; color: string | null; secondaryColor: string | null }

export interface AccountRow {
  id: string; name: string; phone: string | null; debtCents: number; overdueCents: number; creditCents: number;
  /** Otra cuenta del club se llama igual. */ sharedName: boolean;
  oldestDueDate: string | null; peopleCount: number; peopleNames: string;
  people: { firstName: string; dni: string | null }[];
}
export interface Person {
  id: string; firstName: string; lastName: string; dni: string | null; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE';
  categoryId: string; categoryName: string; birthDate: string | null; joinedOn: string; leftOn: string | null;
}
export interface Sport { disciplineName: string; leagueName: string; category: string | null }
/** Un renglón del padrón. Los importes son suyos, no de su cuenta; null sin «Ver deudas y pagos». */
export interface PersonRow {
  id: string; accountId: string; firstName: string; lastName: string; dni: string | null; status: Person['status']; birthDate: string | null;
  joinedOn: string; categoryName: string; phone: string | null; email: string | null; sports: Sport[];
  debtCents: number | null; overdueCents: number | null; monthsOwed: number | null; oldestDueDate: string | null;
  /** De su deuda, lo que se le cobró a la cuenta y no a una persona. */ accountLevelCents: number | null;
  /** Lo que debe la cuenta entera, con lo suyo. */ accountDebtCents: number | null;
  /** De eso, lo que no se sabe de quién es. */ unassignedDebtCents: number | null;
}
export interface PersonDetail extends PersonRow {
  categoryId: string; leftOn: string | null; accountName: string;
  ownPhone: string | null; ownEmail: string | null;
  emergencyName: string | null; emergencyRelation: string | null; emergencyPhone: string | null;
  /** Quienes comparten su cuenta. Vacío para quien está solo. */
  sharesWith: { id: string; firstName: string; lastName: string; status: Person['status'] }[];
  /** Null sin «Ver deudas y pagos»: el carnet dice si está al día. */
  card: { code: string; valid: boolean } | null;
}
/** Disciplinas y categorías en las que hay alguien, para filtrar. */
export interface SportInUse extends Sport { disciplineId: string; leagueId: string }
export interface Account { id: string; name: string; phone: string | null; email: string | null; people: Person[] }
export interface Category {
  id: string; name: string; peopleCount: number; currentPriceCents: number | null;
  prices: { id: string; amountCents: number; validFrom: string }[];
}
export interface Period { id: string; year: number; month: number; dueDate: string; status: 'OPEN' | 'ISSUED' | 'CLOSED' }
/** Un mes con lo que se emitió (ya con descuentos), se cobró y falta. */
export interface PeriodRow extends Period { feeCount: number; issuedCents: number; collectedCents: number; outstandingCents: number }
export interface FeePreview {
  /** Con disciplinas hay un renglón por socio y cuota, con `key`, `personName` y sus descuentos. Sin disciplinas, uno por cuenta, y uno con `personId` por quien se sumó después de emitida. */
  items: {
    accountId: string; accountName: string; amountCents: number; concept: string;
    key?: string; personId?: string | null; personName?: string; netCents?: number; discounts?: { reason: string }[];
    /** Entró a mitad de mes y el club cobra proporcional. */
    proration?: { days: number; monthDays: number; fullCents: number } | null;
  }[];
  discountCents?: number; netCents?: number;
  totalCents: number; alreadyIssuedCount: number; exemptCount: number; joinedLaterCount: number;
  /** Entraron este mes y, por la regla del club, pagan desde el que viene. */ deferredCount: number;
  categoriesWithoutPrice: string[];
}
export interface Statement {
  status: 'UP_TO_DATE' | 'IN_ARREARS';
  totals: { debtCents: number; /** Con lo adelantado. */ creditCents: number; overdueCents: number; advanceCents: number };
  advances: Advance[];
  charges: {
    period: { year: number; month: number } | null; personId: string | null; disciplineId: string | null;
    id: string; concept: string; dueDate: string; amountCents: number; adjustedCents: number; paidCents: number;
    outstandingCents: number; overdue: boolean; status: 'PENDING' | 'PARTIAL' | 'PAID' | 'VOIDED' | 'WAIVED';
    /** `kind` null: lo hizo una persona. Con valor, es automático o una beca. Un importe negativo deshace un descuento. */
    adjustments: { type: 'VOID' | 'DISCOUNT'; kind: string | null; amountCents: number; reason: string; createdAt: string }[];
    /** Es un recargo por mora. `sourcePaidInTime`: la cuota se pagó antes, pero el pago se cargó después. */
    lateFee?: { sourceChargeId: string; sourcePaidInTime: boolean };
  }[];
  payments: {
    id: string; amountCents: number; appliedCents: number; method: PaymentMethod; provider: string | null; providerName: string | null;
    paidAt: string; externalReference: string | null; reversal: { reason: string; createdAt: string } | null;
    /** Lo que devolvió el medio de cobro. */ refundedCents: number;
  }[];
}
/** Una cuota que se paga antes de que se emita. El importe lo calcula la API. */
export interface AdvanceSlot { year: number; month: number; personId: string | null; disciplineId: string | null }
export interface AdvanceOptions {
  year: number; /** Si la cuota sube, no se paga la diferencia. */ priceFrozen: boolean;
  options: (AdvanceSlot & { personName: string | null; disciplineName: string | null; amountCents: number; quotedDueDate: string; status: 'AVAILABLE' | 'ADVANCED' })[];
}
/**
 * Una cuota adelantada. `PENDING`: todavía no se emitió. `SURPLUS`: costó menos y sobran `heldCents`. `NO_CHARGE`: esa cuota no
 * se cobró. `RELEASED`: la plata volvió a la cuenta.
 */
export interface Advance extends AdvanceSlot {
  id: string; paymentId: string; personName: string | null; disciplineName: string | null; amountCents: number; appliedCents: number; heldCents: number;
  status: 'PENDING' | 'APPLIED' | 'SURPLUS' | 'NO_CHARGE' | 'RELEASED'; priceFrozen: boolean;
}
/** Lo que espera una decisión: plata de más, de menos o devuelta, y adelantos que no se usaron. */
export interface PaymentReviews {
  excess: {
    paymentId: string; accountId: string; accountName: string; reason: string; /** Libre hoy. */ excessCents: number; /** Faltó para lo que quiso adelantar. */ shortCents: number;
    refundedCents: number; amountCents: number; method: PaymentMethod; paidAt: string;
    /** Con `PRICE_UNCONFIRMED`: cuánto más sale la cuota que lo que se adelantó. */ riseCents?: number;
  }[];
  advances: (Advance & { accountId: string; accountName: string })[];
}
/** Socios sin DNI y socios con el mismo DNI. */
export interface PersonRef { id: string; firstName: string; lastName: string; status: Person['status']; accountId: string; accountName: string }
export interface MissingDni { total: number; people: (PersonRef & { categoryName: string })[] }
export interface DniConflicts { total: number; groups: { dni: string; people: (PersonRef & { dni: string })[] }[] }
export interface Dashboard {
  period: { year: number; month: number; billedCents: number; collectedCents: number } | null;
  receivedThisMonthCents: number; debtCents: number; overdueCents: number; accountsInArrears: number;
  accountsCount: number; activePeople: number;
}
/** Inicio del club: `/home`. Los porcentajes son enteros; `Bp` son puntos básicos (1 % = 100). */
export interface ClubHome {
  today: string;
  month: { year: number; month: number };
  tasks: {
    unidentifiedTransfers: { count: number; totalCents: number };
    overduePromises: number; unnoticedPeople: number; noPhonePeople: number; /** Socios con algo vencido. */ debtorPeople: number; /** Null: no se pudo calcular. */ lateFeesToReview: number | null;
  };
  progress: { percent: number | null; previousPercent: number | null; chargedCents: number; previousChargedCents: number };
  collection: { collectedCents: number; missingThisMonthCents: number; /** Del mes, sin ser cuotas. */ otherMissingThisMonthCents: number; /** Recargos de las cuotas del mes. */ lateFeesMissingThisMonthCents: number; missingPreviousMonthsCents: number; receivedThisMonthCents: number };
  disciplines: { disciplineId: string; name: string; enrolled: number; debtorPeople: number; overdueCents: number; monthPercent: number | null }[];
  /** Cuota social: lo que se le cobra a cada socio sin disciplina. `debtors` son socios. */
  socialFee: OtherFees;
  /** Lo que se cobró a la cuenta entera, sin socio. `debtors` son socios. */
  accountCharges: OtherFees;
  outliers: { disciplineId: string; disciplineName: string; leagueId: string; category: string; enrolled: number; overdueCents: number; overdueRatioBp: number; clubRatioBp: number }[];
}
interface OtherFees { billedCents: number; overdueCents: number; monthPercent: number | null; debtors: number }
/** Un recargo que quizás no corresponde: la cuota se pagó en término, según la fecha del pago. */
export interface LateFeeToReview {
  chargeId: string; accountId: string; accountName: string; personName: string | null; concept: string;
  period: { year: number; month: number } | null; amountCents: number; paidCents: number; outstandingCents: number; dueDate: string;
}
export interface DisciplinesSummary {
  disciplines: { disciplineId: string; disciplineName: string; enrolled: number }[];
  categories: { disciplineId: string; leagueId: string; leagueName: string; category: string | null; enrolled: number; debtors: number; overdueCents: number }[];
}
export interface FamilyMember {
  personId: string; name: string; status: Person['status']; birthYear: number | null; overdueCents: number; monthsOwed: number; tira: string;
  enrollments: { id: string; disciplineName: string; leagueName: string; category: string | null; active: boolean }[];
}
export interface DebtorFamily {
  accountId: string; name: string; hasPhone: boolean; debtCents: number; overdueCents: number; monthsOwed: number;
  /** Vencimiento más viejo de lo que debe. */
  oldestDueDate: string | null;
  noticed: boolean; lastNotice: { at: string; channel: string } | null;
  promise: { promisedOn: string; amountCents: number; status: PromiseStatus } | null;
  /** Cuotas emitidas a la cuenta entera, sin socio. */
  accountTira: string | null;
  members: FamilyMember[];
}
/** `families` son renglones de la lista; `people`, los socios que deben. */
export interface FamilyTotals { families: number; people: number; overdueCents: number }
/** Totales por meses que debe, con los filtros puestos menos el de meses. `months` 4 es «4 o más»; 0, solo cargos sin mes. */
export interface FamilyTabs { all: FamilyTotals; byMonths: ({ months: number } & FamilyTotals)[] }
export interface DebtorPage { /** Renglones: quienes comparten cuenta son uno. */ total: number; totalPeople: number; totalOverdueCents: number; tabs: FamilyTabs | null; families: DebtorFamily[]; nextCursor: string | null }
export type PromiseStatus = 'PENDING' | 'FULFILLED' | 'OVERDUE' | 'SUPERSEDED';
export type NoticeChannel = 'WHATSAPP' | 'PHONE' | 'EMAIL' | 'IN_PERSON' | 'OTHER';
export interface AccountCollection {
  notices: { id: string; channel: NoticeChannel; note: string | null; at: string; byEmail: string }[];
  promises: { id: string; promisedOn: string; amountCents: number; note: string | null; at: string; status: PromiseStatus; byEmail: string }[];
}
export interface CollectionMessage {
  accountId: string; accountName: string; debtCents: number; overdueCents: number; link: string | null;
  message: string; whatsappUrl: string | null;
}
export interface Transfer {
  id: string; description: string; amountCents: number; occurredOn: string;
  suggestion: {
    source: 'alias' | 'ai' | 'rules' | 'manual'; accountId: string | null; confidence: 'high' | 'medium' | 'low' | null;
    reason: string; candidates: {
      accountId: string; name: string; members: string[]; debtCents: number; exactDebt: boolean;
      sharedName: boolean; phone: string | null; dniEnding: string | null;
    }[];
  } | null;
}
export interface ImportPlan {
  sheet: number; headerRow: number; columns: { index: number; field: string; confidence: 'high' | 'medium' | 'low' }[];
  nameOrder: 'LAST_FIRST' | 'FIRST_LAST'; categories: { from: string; to: string }[]; discardRows: { row: number; reason: string }[];
}
export interface ImportBatch {
  id: string; fileName: string; status: 'ANALYZING' | 'READY' | 'CONFIRMED'; plan: ImportPlan; planSource: 'ai' | 'rules';
  notice: string | null; problem: string | null; sheets: { name: string; rowCount: number; head: string[][] }[];
  report: { people: number; accounts: number; newCategories: string[]; excludedByUser: number; discarded: { row: number; reason: string }[]; /** Socios que no entraron por el DNI. `row`, desde 1. */ pendingCount: number; pending: { row: number; reason: string }[] } | null;
  preview: {
    /** Lo que se está mirando. Va con cada cambio: si otra persona tocó la importación, la API lo rechaza. */ version: string;
    /** Filas que no entran hasta corregir el DNI. */
    pending: { row: number; firstName: string; lastName: string; rawDni: string | null; reason: string }[];
    people: {
      row: number; firstName: string; lastName: string; dni: string | null; birthDate: string | null; category: string;
      phone: string | null; email: string | null; group: number; warnings: string[];
    }[];
    groups: { name: string; rows: number[]; reason: string | null }[];
    discarded: { row: number; reason: string; content: string }[];
    categories: { name: string; count: number }[];
  } | null;
}
/** Por dónde entró: cargado por el club, o desde la app (`MERCADO_PAGO` y `ONLINE`; cuál, en `providerName`). */
export type PaymentMethod = 'CASH' | 'TRANSFER' | 'OTHER' | 'MERCADO_PAGO' | 'ONLINE';
/** El medio de cobro que el club usa. Null si no conectó ninguno; sin `ready` no puede cobrar. */
export type ActiveMethod = { id: string; name: string; ready: boolean } | null;
/** Medio de cobro que el club puede conectar. */
export interface CollectionMethod {
  id: string; name: string; status: 'NOT_CONNECTED' | 'CONNECTED' | 'REVOKED'; active: boolean; ready: boolean; connectedAt: string | null;
  /** Cobros empezados que todavía se pueden pagar. */ openCheckouts: number;
  /** El medio rechazó el acceso: hay que volver a conectarlo. */ reconnectRequired: boolean;
  /** Avisos de pago que tiene que mirar el dueño. */ pendingNotices: number;
  /** Cuentas que el club dejó de usar y se conservan mientras tengan cobros abiertos. */
  retainedAccounts: { providerAccountId: string; retiredAt: string; keepUntil: string; openCheckouts: number }[];
  capabilities: { notifications: boolean; reconciliation: boolean };
  lastReconciliation: {
    at: string; checkedCount: number; createdCount: number;
    discrepancies: { reference: string; amountCents: number; detail: string }[];
  } | null;
}
export type NoticeReason = 'account-unavailable' | 'not-found' | 'provider-error' | 'duplicate';
export interface PaymentNotice {
  id: string; /** Número del pago en el medio de cobro. */ resourceId: string; topic: string; receivedAt: string; reason: NoticeReason;
  /** Null: no se sabe si fue un pago o una devolución. */ paymentStatus: 'APPROVED' | 'REVERSED' | 'PARTIAL_REFUND' | null; refundedCents: number | null;
  /** Con qué pago cargado, o cobro iniciado (`paymentId` null), coincide. */
  match: {
    family: { id: string; name: string }; amountCents: number; paymentId: string | null; reversed: boolean; paidAt: string | null;
    /** Los otros pagos del mismo cobro lo cubren: este está de más y devolverlo no deja deuda. */ surplus: boolean;
  } | null;
}
export interface NoticeAccount { provider: string; providerName: string; providerAccountId: string | null; count: number; notices: PaymentNotice[] }
export interface PublicStatement {
  organizationName: string; organizationColor: string | null; organizationSecondaryColor: string | null; accountName: string; paymentMethod: ActiveMethod; debtCents: number;
  transfer: TransferDetails | null;
  /** Estado del pago con el que se vuelve del medio online, y su recibo si se acreditó. Null si no se preguntó por uno. */
  paymentStatus: PaymentResult['status'] | null;
  receipt: PaymentResult['receipt'];
  charges: { id: string; concept: string; personId: string | null; personName: string | null; dueDate: string; overdue: boolean; outstandingCents: number; status: string }[];
  advancePriceFrozen: boolean;
  advances: PublicAdvance[];
  /** `ref` es opaca: el link público no muestra identificadores. */
  advanceOptions: { ref: string; year: number; month: number; firstName: string | null; disciplineName: string | null; amountCents: number; available: boolean }[];
}
export interface PublicAdvance { year: number; month: number; firstName: string | null; disciplineName: string | null; amountCents: number; priceFrozen: boolean }
/** A dónde transferir por fuera de la app. */
export interface TransferDetails { alias: string | null; cbu: string | null; holder: string; notes: string | null }
/** Cómo se le puede pagar al club. */
export interface PaymentOptions { paymentMethod: ActiveMethod; transfer: TransferDetails | null }
/** Una cuota para elegir y pagar. */
export interface Payable {
  id: string; person: { id: string; name: string } | null; concept: string; dueDate: string; overdue: boolean; outstandingCents: number; status?: string;
}
/** Cómo terminó un pago online: el recibo aparece cuando el pago entró a la cuenta. */
export interface PaymentResult { status: 'PAID' | 'PENDING' | 'REVERSED'; receipt: Omit<Receipt, 'organizationName' | 'accountId' | 'accountName'> | null }
export interface Receipt {
  id: string; organizationName: string; accountId: string; accountName: string; amountCents: number;
  method: PaymentMethod; provider: string | null; providerName: string | null; paidAt: string; externalReference: string | null;
  reversal: { reason: string } | null; applied: { concept: string; amountCents: number }[]; /** Lo que no cubrió ninguna cuota ni está adelantado. */ creditCents: number;
  refundedCents: number; advances: (Advance | PublicAdvance)[]; /** Lo que la cuota subió y no se cobra. */ bonuses: { concept: string; reason: string; amountCents: number }[];
}

/** Cuenta del socio (`/me/...`): solo lo suyo. */
export interface MemberClub { id: string; name: string; color: string | null; secondaryColor: string | null }
export interface MemberAccount {
  id: string; name: string; status: 'UP_TO_DATE' | 'IN_ARREARS'; debtCents: number; overdueCents: number; creditCents: number;
  people: { id: string; firstName: string; lastName: string; status: 'ACTIVE' | 'SUSPENDED' | 'INACTIVE' }[];
}
export interface MemberCharge {
  id: string; personId: string | null; concept: string; dueDate: string; amountCents: number; adjustedCents: number; paidCents: number;
  outstandingCents: number; overdue: boolean; status: 'PENDING' | 'PARTIAL' | 'PAID' | 'VOIDED' | 'WAIVED';
}
export interface MemberPayment {
  id: string; amountCents: number; appliedCents: number; method: PaymentMethod; provider: string | null; providerName: string | null;
  paidAt: string; externalReference: string | null; reversal: { reason: string } | null;
  applied: { concept: string; amountCents: number }[]; /** Lo que no cubrió ninguna cuota ni está adelantado. */ creditCents: number; refundedCents: number;
  advances: Advance[]; bonuses: Receipt['bonuses'];
}
export interface MemberCard {
  personId: string; accountId: string; firstName: string; lastName: string; status: Person['status']; categoryName: string;
  /** Deporte con su categoría: «Fútbol Quinta». */
  sports: string[];
  /** Falso solo si el club decidió que con cuotas vencidas no vale, y tiene. */
  valid: boolean;
  /** Aleatorio: no dice nada por sí mismo. El QR lleva una dirección de la app con este código. */
  code: string;
}
/** Lo que ve el equipo al escanear un carnet. `familyDebt`: la cuenta debe algo que no se sabe de quién es. */
export interface CardCheck { firstName: string; lastName: string; categoryName: string; sports: string[]; suspended: boolean; upToDate: boolean; familyDebt: boolean; valid: boolean }
export interface Invitation { id: string; email: string; expiresAt: string; role?: Role; relation?: string; permissions?: string[] }
export interface InvitationCreated { id: string; email: string; expiresAt: string; link: string | null }
