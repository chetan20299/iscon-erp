// Phase 8 billing end to end (manual payment mode: no Razorpay keys on the test server).
// Uses a freshly registered business so the seeded demo tenants keep their plans.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { allowTestSignup, markTestBusinessesDemo } from './helpers';
import postgres from 'postgres';

process.loadEnvFile('.env.local');
const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
test.afterAll(async () => { await db.end(); });

async function login(browser: Browser, email: string, password = 'Demo@12345'): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  if (email === 'admin@platform.local') await markTestBusinessesDemo();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

async function register(page: Page) {
  const n = Date.now();
  await allowTestSignup();
  await page.goto('/register');
  await page.getByLabel('Company name').fill(`E2E Billing ${n}`);
  await page.getByLabel('Brand name').fill('E2E Chaat');
  await page.getByLabel('Your full name').fill('E2E Billing Owner');
  await page.getByLabel('Email').fill(`billing.${n}@e2e.local`);
  await page.getByLabel(/^Password/).fill('Strong-Pass-2026');
  await page.getByLabel('Confirm password').fill('Strong-Pass-2026');
  await page.getByRole('button', { name: /Start 14-day free trial/ }).click();
  await page.waitForURL(/\/dashboard/);
  return `E2E Billing ${n}`;
}

test('trial business chooses a plan, admin marks the invoice paid, plan becomes active', async ({ page, browser }) => {
  const name = await register(page);
  await page.goto('/billing');
  await expect(page.getByRole('heading', { name: 'Plan & Billing' })).toBeVisible();
  await expect(page.getByText('Online payments are not set up')).toBeVisible();
  await expect(page.getByText('Free trial', { exact: true })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Outlets' })).toBeVisible();

  await page.getByRole('link', { name: 'Yearly' }).click();
  await expect(page).toHaveURL(/cycle=yearly/);
  await page.getByRole('link', { name: 'Monthly' }).click();
  const starter = page.locator('div').filter({ has: page.getByRole('heading', { name: 'Starter' }) }).filter({ has: page.getByRole('button', { name: 'Choose this plan' }) }).last();
  await starter.getByRole('button', { name: 'Choose this plan' }).click();
  await expect(page.getByText(/Invoice SUB-\d+ for/)).toBeVisible();
  await expect(page.getByText('Unpaid').first()).toBeVisible();
  await expect(page.getByText('Free trial', { exact: true })).toBeVisible(); // not active until paid

  const sa = await login(browser, 'admin@platform.local');
  await sa.goto(`/platform/billing?q=${encodeURIComponent(name)}`);
  await sa.getByText(name).click();
  await sa.getByLabel('Payment reference (UTR / cheque no.)').fill('UTR-E2E-1');
  await sa.getByRole('button', { name: 'Mark paid' }).click();
  await sa.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(sa.getByText(/marked paid/)).toBeVisible();

  await page.reload();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
  await expect(page.getByText('Paid', { exact: true }).filter({ visible: true }).first()).toBeVisible(); // phone + laptop layouts both render
  await expect(page.getByText('Bank / UPI · UTR-E2E-1').filter({ visible: true }).first()).toBeVisible();

  await sa.goto('/platform/billing/events');
  await expect(sa.getByText('invoice.marked_paid').filter({ visible: true }).first()).toBeVisible();
});

test('read-only business can view and pay but cannot save changes', async ({ page, browser }) => {
  const name = await register(page);
  const sa = await login(browser, 'admin@platform.local');
  await sa.goto(`/platform/billing?q=${encodeURIComponent(name)}`);
  await sa.getByText(name).click();
  await sa.getByLabel('Reason for read-only').fill('E2E test');
  await sa.getByRole('button', { name: 'Suspend (read-only)' }).click();
  await sa.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(sa.getByText(/Subscription suspended/)).toBeVisible();

  await page.goto('/dashboard');
  await expect(page.getByText(/Your account is read-only/)).toBeVisible();
  await page.goto('/outlets/new');
  await page.getByLabel('Outlet name').fill('Blocked Cart');
  await page.getByRole('button', { name: /Save/ }).first().click();
  await expect(page).toHaveURL(/\/billing\?readonly=1/);
  const [{ n }] = await db`SELECT count(*)::int AS n FROM outlets o JOIN tenants t ON t.id = o.tenant_id WHERE t.name = ${name}`;
  expect(n).toBe(0);
  await expect(page.getByRole('button', { name: 'Choose this plan' }).first()).toBeEnabled(); // paying stays possible
});

test('owner cancels the plan at period end, then undoes it', async ({ page }) => {
  const name = await register(page);
  await page.goto('/billing');
  await page.getByRole('button', { name: 'Cancel plan' }).click();
  await page.getByRole('button', { name: 'Yes, cancel my plan' }).click();
  await expect(page.getByText(/Your plan ends on/).first()).toBeVisible();
  await expect(page.getByText('Free trial', { exact: true })).toBeVisible(); // still running until the end date
  await page.getByRole('button', { name: 'Keep my plan' }).click();
  await expect(page.getByText(/Cancellation undone/)).toBeVisible();
  const types = (await db`SELECT e.event_type FROM billing_events e JOIN tenants t ON t.id = e.tenant_id WHERE t.name = ${name}`).map((r) => r.event_type);
  expect(types).toEqual(expect.arrayContaining(['plan.cancel_requested', 'plan.cancel_undone']));
  const [{ n }] = await db`SELECT count(*)::int AS n FROM audit_logs a JOIN tenants t ON t.id = a.tenant_id WHERE t.name = ${name} AND a.action LIKE 'billing.plan_cancel%'`;
  expect(n).toBe(2);
});

test('manual-mode upgrade waits for payment; the plan changes when the invoice is marked paid', async ({ page, browser }) => {
  const name = await register(page);
  // Put the business on a paid Starter plan, half way through its month.
  await db`UPDATE subscriptions s SET status = 'active', plan_id = (SELECT id FROM subscription_plans WHERE code = 'starter'), price = 1499,
           trial_ends_at = NULL, current_period_start = now() - interval '15 days', current_period_end = now() + interval '15 days'
           FROM tenants t WHERE t.id = s.tenant_id AND t.name = ${name} AND s.status = 'trialing'`;
  await page.goto('/billing');
  const growth = page.locator('div').filter({ has: page.getByRole('heading', { name: 'Growth' }) }).filter({ has: page.getByRole('button', { name: 'Upgrade now' }) }).last();
  await growth.getByRole('button', { name: 'Upgrade now' }).click();
  await expect(page.getByText(/Upgrade to Growth is waiting for payment/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('upgrade-waiting')).toContainText('Upgrade to Growth waiting for payment');
  await expect(page.getByText('Starter', { exact: true }).first()).toBeVisible(); // current plan unchanged

  const sa = await login(browser, 'admin@platform.local');
  await sa.goto(`/platform/billing?q=${encodeURIComponent(name)}`);
  await sa.getByText(name).click();
  await sa.getByLabel('Payment reference (UTR / cheque no.)').fill('UTR-E2E-UP');
  await sa.getByRole('button', { name: 'Mark paid' }).click();
  await sa.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(sa.getByText(/The upgrade now applies/)).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('upgrade-waiting')).toHaveCount(0);
  const [s] = await db`SELECT p.code FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id JOIN tenants t ON t.id = s.tenant_id
                       WHERE t.name = ${name} AND s.status = 'active'`;
  expect(s.code).toBe('growth');
});

test('owner downloads a data export once; a second try within 10 minutes waits', async ({ page }) => {
  await register(page); // a fresh business: no export in the last 10 minutes, even when the suite is re-run
  await page.goto('/settings');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download data (.zip)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^data-export-\d{4}-\d{2}-\d{2}\.zip$/);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Download data (.zip)' }).click();
  await expect(page.getByText(/try again in 10 minutes/)).toBeVisible();
});

test('webhook rejects a bad signature', async ({ request }) => {
  const r = await request.post('/api/v1/billing/webhooks/razorpay', {
    data: '{"event":"subscription.charged"}', headers: { 'content-type': 'application/json', 'x-razorpay-signature': '00'.repeat(32) },
  });
  expect([401, 503]).toContain(r.status()); // 503 when RAZORPAY_WEBHOOK_SECRET is not set on the test server
});

test('billing page has no sideways scroll on a small phone', async ({ browser }) => {
  const page = await login(browser, 'owner@iscon.local');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/billing');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
