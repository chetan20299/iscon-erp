// Every Phase 1–6 screen at every required width: no horizontal overflow, navigation present.
import { expect, test, type Page } from '@playwright/test';
import { markTestBusinessesDemo } from './helpers';
import postgres from 'postgres';

const WIDTHS = [320, 360, 375, 390, 414, 768, 820, 1024, 1280, 1440, 1920];
const TENANT_PAGES = ['/dashboard', '/users', '/users/new', '/roles', '/audit', '/profile', '/more',
  '/products', '/products/new', '/products/categories', '/products/units', '/vendors', '/vendors/new', '/warehouses', '/warehouses/new',
  '/outlets', '/outlets/new', '/franchise-owners', '/brands', '/upgrade?feature=recipes',
  '/stock', '/stock?tab=low', '/stock?tab=expiry', '/stock/in', '/stock/out?kind=wastage', '/stock/out?kind=issue', '/stock/transfer', '/stock/adjust', '/stock/count', '/stock/movements',
  '/purchases', '/purchases?tab=requests', '/purchases?tab=receipts', '/purchases?tab=bills', '/purchases/requests/new', '/purchases/orders/new', '/purchases/bills/new',
  '/payments', '/payments?tab=vendors', '/payments?tab=payments', '/payments?tab=notes', '/payments/new', '/payments/notes/new', '/notifications', '/settings',
  '/orders', '/orders?tab=approve', '/orders/new', '/dues', '/dues?tab=invoices', '/dues?tab=payments', '/dues/payments/new',
  '/sales', '/sales/new', '/sales/consumption', '/sales/import', '/recipes',
  '/expenses', '/expenses/new', '/reports', '/reports/pnl', '/reports/sales-daily', '/reports/sales-items', '/reports/stock-on-hand', '/reports/gst-summary',
  '/reports/vendor-ageing', '/reports/outlet-dues-ageing', '/risk', '/risk/rules', '/billing', '/no-such-page'];
// Detail pages (ids looked up from the seeded data at run time).
const DETAIL_SQL: [string, string][] = [
  ['/orders/', 'SELECT id FROM franchise_orders ORDER BY created_at LIMIT 1'], ['/dues/invoices/', 'SELECT id FROM franchise_invoices ORDER BY created_at LIMIT 1'],
  ['/dues/payments/', 'SELECT id FROM franchise_payments ORDER BY created_at LIMIT 1'], ['/dues/outlets/', "SELECT id FROM outlets WHERE code = 'OUT-001' LIMIT 1"],
  ['/sales/', 'SELECT id FROM sales_entries ORDER BY created_at LIMIT 1'], ['/recipes/', "SELECT product_id AS id FROM recipes WHERE status = 'active' LIMIT 1"],
  ['/purchases/orders/', 'SELECT id FROM purchase_orders ORDER BY created_at LIMIT 1'], ['/purchases/bills/', 'SELECT id FROM purchase_invoices ORDER BY created_at LIMIT 1'],
  ['/payments/', 'SELECT id FROM vendor_payments ORDER BY created_at LIMIT 1'], ['/vendors/', 'SELECT id FROM vendors ORDER BY name LIMIT 1'],
  ['/outlets/', "SELECT id FROM outlets WHERE code = 'OUT-001' LIMIT 1"], ['/warehouses/', 'SELECT id FROM warehouses ORDER BY code LIMIT 1'],
  ['/products/', 'SELECT id FROM products ORDER BY name LIMIT 1'], ['/stock/movements/', 'SELECT id FROM stock_movements ORDER BY created_at LIMIT 1'],
  ['/expenses/', 'SELECT id FROM expenses ORDER BY created_at LIMIT 1'], ['/risk/alerts/', 'SELECT id FROM risk_alerts ORDER BY created_at LIMIT 1'],
  ['/risk/investigations/', 'SELECT id FROM investigations ORDER BY created_at LIMIT 1'], ['/purchases/requests/', 'SELECT id FROM purchase_requests ORDER BY created_at LIMIT 1'],
  ['/purchases/receipts/', 'SELECT id FROM goods_receipts ORDER BY created_at LIMIT 1'], ['/users/', 'SELECT id FROM memberships ORDER BY created_at LIMIT 1'],
  ['/print/franchise-invoice/', 'SELECT id FROM franchise_invoices ORDER BY created_at LIMIT 1'], ['/print/sale/', 'SELECT id FROM sales_entries ORDER BY created_at LIMIT 1'],
  ['/print/purchase-order/', 'SELECT id FROM purchase_orders ORDER BY created_at LIMIT 1'], ['/print/vendor-payment/', 'SELECT id FROM vendor_payments ORDER BY created_at LIMIT 1'],
];
let DETAIL_PAGES: string[] = [];
test.beforeAll(async () => {
  process.loadEnvFile('.env.local');
  const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
  const [t] = await db`SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  DETAIL_PAGES = [];
  for (const [path, q] of DETAIL_SQL) {
    const [r] = await db.unsafe(q.replace(/ (ORDER BY|LIMIT)/, ` ${q.includes('WHERE') ? 'AND' : 'WHERE'} tenant_id = '${t.tenant_id}' $1`));
    if (r) DETAIL_PAGES.push(path + r.id);
  }
  await db.end();
});
const PLATFORM_PAGES = ['/platform', '/platform/tenants', '/platform/plans', '/platform/billing', '/platform/billing/events'];
const PUBLIC_PAGES = ['/login', '/register'];

async function login(page: Page, email: string) {
  if (email === 'admin@platform.local') await markTestBusinessesDemo();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/dashboard|platform/);
}

async function noOverflow(page: Page, label: string) {
  const { scroll, inner, root } = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-scroll-root]'); // laptop: the page scrolls inside this box
    return { scroll: document.documentElement.scrollWidth, inner: window.innerWidth, root: r ? r.scrollWidth - r.clientWidth : 0 };
  });
  expect.soft(scroll, `${label}: page is ${scroll}px wide in a ${inner}px window`).toBeLessThanOrEqual(inner);
  expect.soft(root, `${label}: main area scrolls sideways by ${root}px`).toBeLessThanOrEqual(0);
  // No text squeezed into a narrow column (a word broken letter by letter): every text of 4+ letters that wraps
  // onto 3+ lines must keep at least 4 letters per line on average.
  const squeezed = await page.evaluate(() => {
    const bad: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const letters = text.replace(/\s+/g, '').length;
      if (letters < 4) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      const lines = new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size;
      if (lines >= 3 && letters / lines < 4) bad.push(`"${text.slice(0, 40)}" on ${lines} lines`);
    }
    return bad.slice(0, 5);
  });
  expect.soft(squeezed, `${label}: squeezed text`).toEqual([]);
}

for (const width of WIDTHS) {
  test(`layout at ${width}px`, async ({ browser }) => {
    test.setTimeout(900_000); // ~90 pages per width
    const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 800 : 900 }, hasTouch: width < 1024 });
    const page = await ctx.newPage();
    for (const path of PUBLIC_PAGES) { await page.goto(path); await noOverflow(page, path); }

    await login(page, 'owner@iscon.local');
    for (const path of [...TENANT_PAGES, ...DETAIL_PAGES]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle'); // a page may still redirect on the client after load
      if (path !== '/no-such-page') expect.soft(new URL(page.url()).pathname, `${path} redirected`).toBe(path.split('?')[0]);
      await noOverflow(page, path);
      // Phones get the bottom bar; tablets/desktops get the sidebar.
      const nav = width < 768 ? page.getByRole('navigation', { name: 'Quick' }) : page.getByRole('navigation', { name: 'Main' });
      // Printed bills are a bare A4 page; an unknown address gets the stand-alone 404 page.
      if (!path.startsWith('/print/') && path !== '/no-such-page') await expect(nav).toBeVisible();
    }
    if ([320, 390, 820, 1440].includes(width)) await page.goto('/dashboard').then(() => page.screenshot({ path: `e2e/.results/dashboard-${width}.png`, fullPage: true }));

    await ctx.clearCookies();
    await login(page, 'admin@platform.local');
    for (const path of PLATFORM_PAGES) { await page.goto(path); await noOverflow(page, path); }
    await ctx.close();
  });
}
