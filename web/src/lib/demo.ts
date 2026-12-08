// Demo mode: one-click login as any role, plus clearly labelled SAMPLE figures for modules not built yet.
// Off unless DEMO_MODE=true, and even then only for businesses marked tenants.is_demo.
// Never set DEMO_MODE on a production deployment that holds real customers.
export const DEMO_MODE = process.env.DEMO_MODE === 'true';

export const DEMO_ACCOUNTS = [
  { email: 'admin@platform.local', role: 'Super Admin', who: 'SaaS owner: all customers & plans' },
  { email: 'owner@iscon.local', role: 'Brand Admin', who: 'Iscon Head Office' },
  { email: 'ops@iscon.local', role: 'Operations Head', who: 'Admin · second approver for big orders' },
  { email: 'area@iscon.local', role: 'Area Manager', who: 'Watches 3 outlets' },
  { email: 'warehouse@iscon.local', role: 'Warehouse Manager', who: 'Ahmedabad Central Kitchen' },
  { email: 'purchase@iscon.local', role: 'Purchase Manager', who: 'Buys from vendors' },
  { email: 'accounts@iscon.local', role: 'Accounts Manager', who: 'Payments & dues' },
  { email: 'franchise1@iscon.local', role: 'Franchise Owner', who: 'Owns 3 carts' },
  { email: 'outlet1@iscon.local', role: 'Outlet Manager', who: 'Runs CG Road cart' },
  { email: 'cart1@iscon.local', role: 'Cart Operator', who: 'Sells at the cart' },
] as const;
export const DEMO_EMAILS: readonly string[] = DEMO_ACCOUNTS.map((a) => a.email);

type Tile = { label: string; value: string; hint?: string; tone?: 'red' | 'amber' | 'green' };
type Row = { title: string; detail: string; tag?: string; tone?: 'red' | 'amber' | 'green' | 'blue' };
export type SamplePreview = { tiles: Tile[]; lists: { title: string; phase: number; rows: Row[] }[] };

// Every module is live (Phase 9): no role has sample figures any more. Outlet ranking = risk scores; wastage = reports.
const PREVIEWS: Record<string, SamplePreview> = {};
export const samplePreview = (roleCode: string | null) => PREVIEWS[roleCode ?? ''] ?? null;
