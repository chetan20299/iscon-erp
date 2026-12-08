// Plan feature keys and limit keys. subscription_plans.features / .limits use these.

export const FEATURES = {
  inventory_basic: 'Basic inventory',
  inventory_advanced: 'Advanced inventory (batches, FIFO)',
  reports_basic: 'Basic reports',
  reports_advanced: 'Detailed reports',
  franchise_ordering: 'Franchise ordering portal',
  vendors: 'Vendor management',
  purchases: 'Purchase management',
  payments: 'Payment tracking',
  recipes: 'Recipe / BOM',
  sales_reconciliation: 'Sales reconciliation',
  fraud_detection: 'Fraud detection',
  expenses: 'Expense management',
  advanced_permissions: 'Advanced permissions',
  multi_brand: 'Multiple brands',
  api_access: 'API / POS integrations',
  priority_support: 'Priority support',
} as const;
export type Feature = keyof typeof FEATURES;

export const LIMITS = {
  max_brands: 'Brands',
  max_outlets: 'Outlets',
  max_warehouses: 'Warehouses',
  max_users: 'Users',
  max_monthly_transactions: 'Transactions / month',
  max_storage_mb: 'Storage (MB)',
} as const;
export type LimitKey = keyof typeof LIMITS;
export type Limits = Partial<Record<LimitKey, number | null>>;

/** null/undefined limit = unlimited. */
export function withinLimit(limits: Limits, key: LimitKey, currentCount: number): boolean {
  const max = limits[key];
  return max === null || max === undefined || currentCount < max;
}

export const hasFeature = (features: readonly string[] | undefined, f: Feature) => !!features?.includes(f);
