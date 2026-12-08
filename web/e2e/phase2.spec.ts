// Phase 2 workflows + demo mode, against the seeded dev database with DEMO_MODE=true.
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import { DEMO_ACCOUNTS } from '../src/lib/demo';

process.loadEnvFile('.env.local');
const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
// Businesses registered by other e2e tests are test data too; Super Admin demo login needs every business to be demo.
test.beforeAll(async () => { await db`UPDATE tenants SET is_demo = true WHERE id IN (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email LIKE '%@e2e.local')`; });
test.afterAll(async () => { await db.end(); });

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

for (const a of DEMO_ACCOUNTS) {
  test(`demo login: ${a.role}`, async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: new RegExp(`^${a.role}`) }).click();
    await page.waitForURL(/dashboard|platform/);
    if (a.role !== 'Super Admin') {
      // All figures are live now (Phase 9): no role sees sample data.
      await expect(page.getByText('SAMPLE DATA')).toHaveCount(0);
      await expect(page.getByText('Demo mode · switch role')).toBeVisible();
    }
    for (const w of [390, 1280]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.screenshot({ path: `e2e/.results/demo-${a.role.replace(/\s+/g, '-').toLowerCase()}-${w}.png`, fullPage: true });
    }
  });
}

test('demo login refuses Super Admin while a real (non-demo) business exists', async ({ page }) => {
  const [t] = await db`UPDATE tenants SET is_demo = false WHERE id = (SELECT id FROM tenants WHERE is_demo ORDER BY created_at DESC LIMIT 1) RETURNING id`;
  try {
    await page.goto('/login');
    await page.getByRole('button', { name: /^Super Admin/ }).click();
    await expect(page.getByText('Demo login is not available for this account.')).toBeVisible();
  } finally {
    await db`UPDATE tenants SET is_demo = true WHERE id = ${t.id}`;
  }
});

test('demo role bar switches role in one tap', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /^Brand Admin/ }).click();
  await page.waitForURL(/dashboard/);
  await page.getByRole('button', { name: 'Cart Operator', exact: true }).click();
  await expect(page.getByText('Cart Operator · Iscon', { exact: false }).first()).toBeVisible();
});

test('franchise owner sees only their own outlets', async ({ page }) => {
  await login(page, 'franchise2@iscon.local');
  await page.goto('/outlets');
  await expect(page.getByRole('heading', { name: 'My outlets' })).toBeVisible();
  const body = page.locator('main');
  await expect(body).toContainText('Bopal Cart');
  await expect(body).not.toContainText('CG Road Cart');
  // Direct link to someone else's outlet is a 404, not a leak.
  await page.context().clearCookies();
  await login(page, 'franchise1@iscon.local');
  await page.goto('/outlets');
  const href = await page.getByRole('link', { name: 'CG Road Cart' }).first().getAttribute('href');
  await page.context().clearCookies();
  await login(page, 'franchise2@iscon.local');
  // Streamed pages (with a loading skeleton) already sent 200, so check what is shown instead of the status.
  await page.goto(href!);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('admin adds a product, vendor and outlet', async ({ page }) => {
  const tag = Date.now().toString().slice(-6);
  await login(page, 'owner@iscon.local');

  await page.goto('/products/new');
  await page.getByLabel(/^Product name/).fill(`Test Masala ${tag}`);
  await page.getByLabel(/^Type/).selectOption({ label: 'Raw material' });
  await page.getByLabel(/^HSN code/).fill('12ab');
  await page.getByRole('button', { name: /Save product/ }).click();
  await expect(page.getByText('HSN code is 4 to 8 digits.')).toBeVisible();
  // A failed save keeps every entered value, selects included.
  await expect(page.getByLabel(/^Type/)).toHaveValue('raw_material');
  await expect(page.getByLabel(/^Product name/)).toHaveValue(`Test Masala ${tag}`);
  await page.getByLabel(/^HSN code/).fill('0910');
  await page.getByRole('button', { name: /Save product/ }).click();
  await expect(page.getByText('Product saved.')).toBeVisible();
  await expect(page.getByRole('heading', { name: `Test Masala ${tag}` })).toBeVisible();

  await page.goto('/vendors/new');
  await page.getByLabel(/^Vendor name/).fill(`Test Traders ${tag}`);
  await page.getByLabel(/^Mobile/).fill('9876543210');
  await page.getByLabel(/^GSTIN/).fill('24AAPFA5678M1ZA'); // wrong check digit
  await page.getByRole('button', { name: /Save vendor/ }).click();
  await expect(page.getByText(/GSTIN/).and(page.getByRole('alert'))).toBeVisible();
  await page.getByLabel(/^GSTIN/).fill('');
  await page.getByRole('button', { name: /Save vendor/ }).click();
  await expect(page.getByText('Vendor saved.')).toBeVisible();

  await page.goto('/outlets/new');
  await page.getByLabel(/^Outlet name/).fill(`Test Cart ${tag}`);
  await page.getByLabel(/^Franchise owner/).selectOption({ label: 'Suresh Parmar (Franchise Owner)' });
  await page.getByRole('button', { name: /Save outlet/ }).click();
  await expect(page.getByText('Outlet saved.')).toBeVisible();
});
