// Plain-English wording for audit entries.
import type { T } from './i18n';
const ACTIONS: Record<string, string> = {
  INSERT: 'Created', UPDATE: 'Updated', DELETE: 'Removed',
  'auth.login': 'Logged in', 'auth.logout': 'Logged out', 'auth.logout_all': 'Logged out of all devices',
  'auth.password_changed': 'Changed password', 'auth.switch_tenant': 'Opened business',
  'auth.mfa_verified': 'Passed two-step login', 'auth.mfa_failed': 'Wrong two-step login code', 'auth.mfa_enabled': 'Turned on two-step login',
  'auth.mfa_disabled': 'Turned off two-step login', 'auth.mfa_codes_renewed': 'Made new recovery codes',
  'tenant.registered': 'Registered business', 'data.export': 'Downloaded all data',
  'billing.plan_cancelled': 'Cancelled the plan (ends at period end)', 'billing.plan_cancel_undone': 'Undid the plan cancellation',
  'auth.mfa_reset_by_admin': 'Two-step login reset by Super Admin',
};
const ENTITIES: Record<string, string> = {
  users: 'user', memberships: 'staff access', roles: 'role', tenants: 'business', brands: 'brand',
  subscriptions: 'subscription', subscription_plans: 'plan', billing_invoices: 'plan invoice', billing_payments: 'plan payment',
  units: 'unit', product_categories: 'category', products: 'product', product_units: 'unit conversion', vendors: 'vendor',
  vendor_products: 'vendor price', warehouses: 'warehouse', warehouse_bins: 'bin', outlets: 'outlet', documents: 'document',
  stock_movements: 'stock entry', stock_batches: 'batch', outlet_reorder_levels: 'outlet reorder level',
  purchase_settings: 'purchase settings', purchase_requests: 'purchase request', purchase_request_lines: 'purchase request item',
  purchase_orders: 'purchase order', purchase_order_lines: 'purchase order item', approvals: 'approval', goods_receipts: 'goods receipt',
  goods_receipt_lines: 'goods receipt item', purchase_invoices: 'vendor bill', purchase_invoice_lines: 'vendor bill item',
  vendor_payments: 'vendor payment', vendor_notes: 'debit/credit note', payment_allocations: 'bill settlement',
  franchise_orders: 'outlet order', franchise_order_lines: 'outlet order item', franchise_invoices: 'outlet invoice', franchise_invoice_lines: 'outlet invoice item',
  franchise_payments: 'outlet payment', franchise_allocations: 'outlet invoice settlement',
  recipes: 'recipe', recipe_lines: 'recipe material', sales_entries: 'sales entry', sales_lines: 'sales item', api_keys: 'POS key',
  notifications: 'notification', notification_reads: 'notification read',
  risk_rules: 'risk rule', risk_alerts: 'risk alert', investigations: 'investigation', investigation_notes: 'investigation note',
  expense_settings: 'expense settings', expense_categories: 'expense category', recurring_expenses: 'monthly expense', expenses: 'expense', budgets: 'budget',
};

/** Pass `t` for the user's language (keys audit.action.* / audit.entity.*, English fallback). */
export function describeAudit(action: string, entity: string, t?: T) {
  const verb = t ? t.dyn(`audit.action.${action}`, ACTIONS[action] ?? action) : ACTIONS[action] ?? action;
  return action.includes('.') ? verb : t ? t('audit.pattern', { verb, entity: entityLabel(entity, t) }) : `${verb} ${entityLabel(entity)}`;
}
export const entityLabel = (e: string, t?: T) => (t ? t.dyn(`audit.entity.${e}`, ENTITIES[e] ?? e) : ENTITIES[e] ?? e);
