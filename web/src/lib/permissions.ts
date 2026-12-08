// Permission catalog — the single source of truth. roles.permissions stores these keys.
// Keys for modules built in later phases are defined now so roles stay stable as modules ship.

export const PERMISSION_GROUPS = [
  { group: 'Administration', items: [
    ['dashboard.view', 'View dashboard'],
    ['users.view', 'View staff list'],
    ['users.manage', 'Add, change and disable staff'],
    ['roles.manage', 'Create and edit roles'],
    ['settings.manage', 'Change business settings'],
    ['billing.manage', 'Manage subscription'],
    ['audit.view', 'View audit trail'],
  ] },
  { group: 'Locations', items: [
    ['outlets.view', 'View outlets'],
    ['outlets.manage', 'Add and edit outlets'],
    ['warehouses.manage', 'Add and edit warehouses'],
  ] },
  { group: 'Products & Inventory', items: [
    ['products.view', 'View products'],
    ['products.manage', 'Add and edit products'],
    ['inventory.view', 'Check stock'],
    ['inventory.move', 'Add stock, transfer, receive'],
    ['inventory.adjust', 'Correct stock and reverse entries'],
    ['inventory.wastage', 'Record wastage at own location'],
    ['inventory.count', 'Do physical stock count'],
    ['inventory.reorder', 'Set outlet reorder levels'],
  ] },
  { group: 'Vendors & Purchase', items: [
    ['vendors.view', 'View vendors'],
    ['vendors.manage', 'Add and edit vendors'],
    ['purchase.request', 'Create purchase requests'],
    ['purchase.approve', 'Approve purchases'],
    ['purchase.receive', 'Receive goods (GRN)'],
  ] },
  { group: 'Payments & Expenses', items: [
    ['payments.view', 'View payments and ledgers'],
    ['payments.record', 'Record payments'],
    ['payments.approve', 'Approve payments'],
    ['expenses.record', 'Add expenses'],
    ['expenses.approve', 'Approve expenses'],
  ] },
  { group: 'Franchise Orders', items: [
    ['orders.place', 'Place material orders'],
    ['orders.approve', 'Approve franchise orders'],
    ['orders.dispatch', 'Pack and dispatch orders'],
    ['orders.receive', 'Confirm received material'],
  ] },
  { group: 'Sales & Recipes', items: [
    ['sales.record', 'Enter sales'],
    ['sales.import', 'Import sales files'],
    ['recipes.manage', 'Manage recipes (BOM)'],
  ] },
  { group: 'Reports & Risk', items: [
    ['reports.view', 'View reports'],
    ['reports.export', 'Download reports (CSV, Excel)'],
    ['reports.pnl', 'View profit and loss (P&L)'],
    ['risk.view', 'View risk alerts'],
    ['risk.investigate', 'Investigate and resolve alerts'],
  ] },
] as const;

export type Permission = (typeof PERMISSION_GROUPS)[number]['items'][number][0];
export const ALL_PERMISSIONS: Permission[] = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i[0]));
const KNOWN = new Set<string>(ALL_PERMISSIONS);
export const isPermission = (k: string): k is Permission => KNOWN.has(k);

/** Anyone who works on purchasing. Vendor data is head-office only: franchise and outlet roles have none of these. */
export const PURCHASING: readonly Permission[] = ['purchase.request', 'purchase.approve', 'purchase.receive', 'payments.view'];

export function can(granted: readonly string[], needed: Permission): boolean {
  return granted.includes(needed);
}

// Roles created for every new tenant. Brand Admin is locked (always has everything) to prevent lock-out.
export const SYSTEM_ROLES: { code: string; name: string; description: string; permissions: Permission[] }[] = [
  { code: 'brand_admin', name: 'Brand Admin', description: 'Head Office. Full access to everything.', permissions: ALL_PERMISSIONS },
  { code: 'area_manager', name: 'Area Manager', description: 'Watches assigned outlets.', permissions: [
    'dashboard.view', 'users.view', 'outlets.view', 'products.view', 'inventory.view', 'inventory.reorder', 'orders.approve',
    'reports.view', 'reports.export', 'risk.view', 'risk.investigate'] },
  { code: 'warehouse_manager', name: 'Warehouse Manager', description: 'Runs a warehouse: receive, store, dispatch.', permissions: [
    'dashboard.view', 'products.view', 'inventory.view', 'inventory.move', 'inventory.adjust', 'inventory.count', 'inventory.wastage',
    'purchase.receive', 'orders.dispatch', 'reports.view', 'reports.export'] },
  { code: 'purchase_manager', name: 'Purchase Manager', description: 'Buys material from vendors.', permissions: [
    'dashboard.view', 'products.view', 'vendors.view', 'vendors.manage', 'inventory.view', 'purchase.request',
    'purchase.approve', 'payments.view', 'reports.view', 'reports.export'] },
  { code: 'accounts_manager', name: 'Accounts Manager', description: 'Payments, ledgers and expenses.', permissions: [
    'dashboard.view', 'vendors.view', 'payments.view', 'payments.record', 'payments.approve', 'expenses.record',
    'expenses.approve', 'reports.view', 'reports.export', 'reports.pnl', 'audit.view'] },
  { code: 'franchise_owner', name: 'Franchise Owner', description: 'Owns one or more outlets. Orders material.', permissions: [
    'dashboard.view', 'outlets.view', 'products.view', 'inventory.view', 'inventory.wastage', 'orders.place', 'orders.receive',
    'sales.record', 'expenses.record', 'reports.view', 'reports.export'] },
  { code: 'outlet_manager', name: 'Outlet Manager', description: 'Runs an outlet day to day.', permissions: [
    'dashboard.view', 'products.view', 'inventory.view', 'inventory.count', 'inventory.wastage', 'orders.place', 'orders.receive',
    'sales.record', 'expenses.record'] },
  { code: 'cart_operator', name: 'Cart Operator', description: 'Staff at the cart. Sales and stock count only.', permissions: [
    'inventory.view', 'inventory.count', 'inventory.wastage', 'sales.record'] },
];
