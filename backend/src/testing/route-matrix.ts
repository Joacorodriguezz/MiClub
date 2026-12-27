import type { Access } from '../modules/memberships/access';

/**
 * Matriz de rutas del equipo de un club y el permiso que exige cada una. Es el contrato: si una
 * ruta cambia de permiso, o se agrega una, esta tabla cambia a propósito en el mismo PR (el test
 * compara la tabla con las rutas reales, en las dos direcciones).
 */
export const ROUTE_MATRIX: Record<string, Access> = {
  // Padrón
  'GET /accounts': 'members.view',
  'GET /accounts/export.csv': 'finance.view',
  'POST /accounts': 'members.edit',
  'GET /accounts/:id': 'members.view',
  'PATCH /accounts/:id': 'members.edit',
  'POST /accounts/:id/people': 'members.edit',
  'PATCH /people/:id': 'members.edit',
  'GET /categories': 'members.view',
  'GET /disciplines': 'members.view',
  'GET /seasons': 'members.view',
  'GET /leagues/:id/equivalences': 'members.view',
  'GET /people/:id/enrollments': 'members.view',
  'POST /people/:id/enrollments': 'members.edit',
  'POST /enrollments/:id/end': 'members.edit',
  'PUT /enrollments/:id/category-exception': 'members.edit',
  'DELETE /enrollments/:id/category-exception': 'members.edit',
  'POST /imports': 'members.edit',
  'GET /imports/:id': 'members.edit',
  'PUT /imports/:id/plan': 'members.edit',
  'POST /imports/:id/confirm': 'members.edit',
  // Deudas y pagos
  'GET /dashboard': 'finance.view',
  'GET /billing-periods': 'finance.view',
  'GET /accounts/:accountId/statement': 'finance.view',
  'GET /payments/:id/receipt': 'finance.view',
  'GET /disciplines/:id/prices': ['finance.view', 'pricing.manage'],
  'GET /discounts': ['finance.view', 'pricing.manage'],
  'GET /debtors': 'finance.view',
  'GET /disciplines-summary': 'finance.view',
  'GET /mercado-pago': 'finance.view',
  'GET /audit-logs': ['club.settings', 'finance.view'],
  // Cargar y anular
  'POST /accounts/:accountId/payments': 'payments.record',
  'POST /accounts/:accountId/payments/:paymentId/reversal': 'payments.void',
  'POST /charges/:chargeId/adjustments': ['payments.void', 'discounts.manage'],
  // Emitir cuotas
  'POST /billing-periods': 'billing.issue',
  'GET /billing-periods/:periodId/preview': 'billing.issue',
  'POST /billing-periods/:periodId/issue': 'billing.issue',
  'POST /accounts/:accountId/charges': 'billing.issue',
  // Descuentos y becas
  'POST /people/:id/scholarships': 'discounts.manage',
  'POST /scholarships/:id/revoke': 'discounts.manage',
  // Avisos
  'POST /collection-messages': 'debtors.notify',
  // Transferencias
  'GET /transfers': 'transfers.reconcile',
  'POST /transfers': 'transfers.reconcile',
  'POST /transfers/:id/confirm': 'transfers.reconcile',
  'POST /transfers/:id/discard': 'transfers.reconcile',
  'POST /mercado-pago/reconcile': 'transfers.reconcile',
  // Precios y disciplinas
  'POST /categories': 'pricing.manage',
  'POST /categories/:id/prices': 'pricing.manage',
  'DELETE /categories/:id': 'pricing.manage',
  'POST /disciplines': 'pricing.manage',
  'PATCH /disciplines/:id': 'pricing.manage',
  'POST /disciplines/:id/leagues': 'pricing.manage',
  'PATCH /leagues/:id': 'pricing.manage',
  'POST /seasons': 'pricing.manage',
  'PATCH /seasons/:id': 'pricing.manage',
  'POST /leagues/:id/equivalences': 'pricing.manage',
  'POST /leagues/:id/equivalences/copy': 'pricing.manage',
  'POST /leagues/:id/equivalences/confirm': 'pricing.manage',
  'POST /leagues/:id/equivalences/reopen': 'pricing.manage',
  'PATCH /equivalences/:id': 'pricing.manage',
  'DELETE /equivalences/:id': 'pricing.manage',
  'POST /disciplines/:id/prices': 'pricing.manage',
  'PUT /discounts/rules/:kind': 'pricing.manage',
  'PUT /discounts/settings': 'pricing.manage',
  // Configuración
  'PATCH /organization': 'club.settings',
  'GET /ai/metrics': 'club.settings',
  // Invitar a socios
  'POST /people/:personId/invitations': 'people.invite',
  'GET /people/:personId/access': 'people.invite',
  'GET /person-invitations/:id/link': 'people.invite',
  'DELETE /person-invitations/:id': 'people.invite',
  'DELETE /person-links/:id': 'people.invite',
  // Cualquiera del equipo
  'GET /organization': 'staff',
  'GET /access': 'staff',
  // Solo el dueño
  'GET /members': 'owner',
  'POST /members': 'owner',
  'DELETE /members/:id': 'owner',
  'PUT /members/:id/permissions': 'owner',
  'GET /permissions/catalog': 'owner',
  'POST /members/invitations': 'owner',
  'GET /members/invitations': 'owner',
  'GET /members/invitations/:id/link': 'owner',
  'DELETE /members/invitations/:id': 'owner',
  'POST /mercado-pago/connect': 'owner',
  'POST /mercado-pago/callback': 'owner',
  'DELETE /mercado-pago': 'owner',
};
