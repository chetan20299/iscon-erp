// Module navigation. `phase` > CURRENT_PHASE renders as "coming soon" instead of a link,
// so no screen pretends to work before its module is built.
import type { IconName } from '@/components/icon';
import type { Permission } from './permissions';

export const CURRENT_PHASE = 9;

export type NavItem = {
  href: string; label: string; icon: IconName; phase: number; permission?: Permission | Permission[]; mobile?: boolean;
};

export const TENANT_NAV: NavItem[] = [
  { href: '/dashboard', label: 'Home', icon: 'home', phase: 1, permission: 'dashboard.view', mobile: true },
  { href: '/stock', label: 'Stock', icon: 'box', phase: 3, permission: 'inventory.view', mobile: true },
  { href: '/orders', label: 'Orders', icon: 'cart', phase: 5, permission: ['orders.place', 'orders.approve', 'orders.dispatch', 'orders.receive'], mobile: true },
  { href: '/dues', label: 'Outlet Dues', icon: 'ledger', phase: 5, permission: ['orders.place', 'payments.view'] },
  { href: '/products', label: 'Products', icon: 'tag', phase: 2, permission: 'products.view' },
  { href: '/outlets', label: 'Outlets', icon: 'store', phase: 2, permission: 'outlets.view', mobile: true },
  { href: '/franchise-owners', label: 'Franchise Owners', icon: 'users', phase: 2, permission: 'outlets.manage' },
  { href: '/warehouses', label: 'Warehouses', icon: 'warehouse', phase: 2, permission: 'inventory.move' },
  { href: '/vendors', label: 'Vendors', icon: 'truck', phase: 2, permission: 'vendors.view' },
  { href: '/purchases', label: 'Purchases', icon: 'receipt', phase: 4, permission: 'purchase.request' },
  { href: '/payments', label: 'Payments', icon: 'wallet', phase: 4, permission: 'payments.view' },
  { href: '/sales', label: 'Sales', icon: 'chef', phase: 6, permission: ['sales.record', 'sales.import'], mobile: true },
  { href: '/recipes', label: 'Recipes', icon: 'list', phase: 6, permission: 'recipes.manage' },
  { href: '/expenses', label: 'Expenses', icon: 'receipt', phase: 7, permission: ['expenses.record', 'expenses.approve'] },
  { href: '/risk', label: 'Risk Alerts', icon: 'alert', phase: 7, permission: 'risk.view' },
  { href: '/reports', label: 'Reports', icon: 'chart', phase: 7, permission: 'reports.view' },
  { href: '/users', label: 'Staff', icon: 'users', phase: 1, permission: 'users.view', mobile: true },
  { href: '/brands', label: 'Brands', icon: 'building', phase: 2, permission: 'settings.manage' },
  { href: '/roles', label: 'Roles', icon: 'shield', phase: 1, permission: 'roles.manage' },
  { href: '/settings', label: 'Settings', icon: 'settings', phase: 4, permission: 'settings.manage' },
  { href: '/billing', label: 'Plan & Billing', icon: 'wallet', phase: 8, permission: 'billing.manage' },
  { href: '/audit', label: 'Audit Trail', icon: 'list', phase: 1, permission: 'audit.view' },
  { href: '/profile', label: 'My Account', icon: 'user', phase: 1 },
];

export const PLATFORM_NAV: NavItem[] = [
  { href: '/platform', label: 'Overview', icon: 'home', phase: 1, mobile: true },
  { href: '/platform/tenants', label: 'Customers', icon: 'building', phase: 1, mobile: true },
  { href: '/platform/plans', label: 'Plans', icon: 'tag', phase: 1, mobile: true },
  { href: '/platform/billing', label: 'Billing', icon: 'wallet', phase: 8 },
  { href: '/platform/users', label: 'Users', icon: 'users', phase: 9 },
  { href: '/platform/errors', label: 'Errors', icon: 'alert', phase: 9 },
  { href: '/profile', label: 'My Account', icon: 'user', phase: 1, mobile: true },
];

export function visibleNav(items: NavItem[], permissions: readonly string[] | null) {
  return items.filter((i) => !i.permission || !permissions || [i.permission].flat().some((x) => permissions.includes(x)));
}
