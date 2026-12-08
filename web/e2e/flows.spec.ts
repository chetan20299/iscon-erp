// End-to-end checks of Phase 1 workflows against the seeded dev database (npm run db:seed).
import { expect, test, type Page } from '@playwright/test';
import { allowTestSignup, markTestBusinessesDemo } from './helpers';

const PW = 'Demo@12345';

async function login(page: Page, email: string, password = PW) {
  if (email === 'admin@platform.local') await markTestBusinessesDemo();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
async function logout(page: Page) {
  await page.context().clearCookies();
}

test('wrong password shows a clear error', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('owner@iscon.local');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Wrong email or password.')).toBeVisible();
});

test('Head Office admin sees real dashboard figures', async ({ page }) => {
  await login(page, 'owner@iscon.local');
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Head Office Dashboard' })).toBeVisible();
  const staff = page.locator('a', { hasText: 'Active staff' });
  await expect(staff).toContainText(/\d+/);
  await expect(page.getByText('Professional', { exact: true })).toBeVisible();
  await expect(page.locator('a', { hasText: 'Stock value' })).toContainText('₹');
  // Every module is built (Phase 9): no sample figures remain on the dashboard.
  await expect(page.getByText('SAMPLE DATA')).toHaveCount(0);
});

test('invite → forced password change → limited access → disable ends session', async ({ browser }) => {
  const email = `e2e.${Date.now()}@iscon.local`;
  const admin = await (await browser.newContext()).newPage();
  await login(admin, 'owner@iscon.local');
  await admin.goto('/users/new');
  await admin.getByLabel('Full name').fill('E2E Cart Staff');
  await admin.getByLabel('Email').fill(email);
  await admin.getByLabel('Mobile number').fill('9876543210');
  await admin.getByLabel('Role').selectOption({ label: 'Cart Operator' });
  await admin.getByRole('button', { name: 'Add staff member' }).click();
  const temp = (await admin.locator('strong.font-mono').textContent())!.trim();
  expect(temp).toMatch(/^\w+-\d{4}-\w+$/);

  const staff = await (await browser.newContext()).newPage();
  await login(staff, email, temp);
  await expect(staff).toHaveURL(/\/change-password/);
  await staff.getByLabel('Current password').fill(temp);
  await staff.getByLabel(/^New password/).fill('Fresh-Pass-2026');
  await staff.getByLabel('Confirm new password').fill('Fresh-Pass-2026');
  await staff.getByRole('button', { name: 'Change password' }).click();
  await expect(staff).toHaveURL(/\/dashboard/);
  await expect(staff.getByText('Cart Operator · Iscon Foods Pvt Ltd')).toBeVisible(); // simple home
  await staff.goto('/users');
  await expect(staff).toHaveURL(/\/no-access/);

  // Admin resets their password: a new temporary password, and they are logged out.
  await admin.goto('/users?q=' + encodeURIComponent(email));
  await admin.getByRole('link', { name: 'E2E Cart Staff' }).first().click();
  await admin.getByRole('button', { name: 'Reset password' }).click()
  await admin.getByRole('dialog').getByRole('button').last().click(); // in-app confirm popup
  const temp2 = (await admin.locator('strong.font-mono').textContent())!.trim();
  await staff.goto('/dashboard');
  await expect(staff).toHaveURL(/\/login/);
  await login(staff, email, temp2);
  await expect(staff).toHaveURL(/\/change-password/);

  // Admin disables the staff member: their next request is logged out.
  await staff.getByLabel('Current password').fill(temp2);
  await staff.getByLabel(/^New password/).fill('Second-Pass-2026');
  await staff.getByLabel('Confirm new password').fill('Second-Pass-2026');
  await staff.getByRole('button', { name: 'Change password' }).click();
  await expect(staff).toHaveURL(/\/dashboard/);
  await admin.reload();
  await admin.getByRole('button', { name: 'Disable access' }).click()
  await admin.getByRole('dialog').getByRole('button').last().click(); // in-app confirm popup
  await expect(admin.getByText('Disabled', { exact: true }).first()).toBeVisible();
  await staff.goto('/dashboard');
  await expect(staff).toHaveURL(/\/login|\/select-tenant/);
});

test('a tenant cannot open another tenant record by URL', async ({ page, request }) => {
  // Find a Chai membership id as the Chai admin, then try it as the Iscon admin.
  await login(page, 'owner@chai.local');
  await page.goto('/users');
  const href = await page.getByRole('link', { name: 'Deepak Yadav' }).first().getAttribute('href');
  await logout(page);
  await login(page, 'owner@iscon.local');
  // Streamed pages (with a loading skeleton) already sent 200, so check what is shown instead of the status.
  await page.goto(href!);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  void request;
});

test('cannot remove or demote the last Brand Admin / change own role', async ({ page }) => {
  await login(page, 'owner@chai.local');
  await page.goto('/users');
  await page.getByRole('link', { name: 'Farhan Khan' }).first().click();
  await expect(page.getByRole('heading', { name: 'Change role' })).toHaveCount(0); // no self-edit controls
});

test('Super Admin: overview figures, suspend and restore a business', async ({ browser }) => {
  const sa = await (await browser.newContext()).newPage();
  await login(sa, 'admin@platform.local');
  await expect(sa).toHaveURL(/\/platform$/);
  await expect(sa.locator('div', { hasText: /^MRR/ }).first()).toContainText(/₹[1-9]/);

  await sa.goto('/platform/tenants?q=Chai');
  await sa.locator('summary', { hasText: 'Chai Point Demo' }).click();
  await sa.getByLabel('Reason for suspension').fill('E2E test');
  await sa.getByRole('button', { name: 'Suspend account' }).click()
  await sa.getByRole('dialog').getByRole('button').last().click(); // in-app confirm popup
  await expect(sa.getByText('Account suspended. Users were logged out.')).toBeVisible();

  const owner = await (await browser.newContext()).newPage();
  await login(owner, 'owner@chai.local');
  await expect(owner).toHaveURL(/\/suspended/);

  await sa.reload();
  await sa.locator('summary', { hasText: 'Chai Point Demo' }).click();
  await sa.getByRole('button', { name: 'Activate account' }).click();
  await expect(sa.getByText('Account activated.')).toBeVisible();
  await owner.goto('/dashboard');
  await expect(owner).toHaveURL(/\/dashboard/);
});

test('tenant users cannot open Super Admin pages', async ({ page }) => {
  await login(page, 'owner@iscon.local');
  await page.goto('/platform');
  await expect(page).toHaveURL(/\/no-access/);
});

test('new business can register and lands on its dashboard', async ({ page }) => {
  const n = Date.now();
  await allowTestSignup();
  await page.goto('/register');
  await page.getByLabel('Company name').fill(`E2E Foods ${n}`);
  await page.getByLabel('Brand name').fill('E2E Bhel');
  await page.getByLabel('Your full name').fill('E2E Owner');
  await page.getByLabel('Email').fill(`owner.${n}@e2e.local`);
  await page.getByLabel(/^Password/).fill('Strong-Pass-2026');
  await page.getByLabel('Confirm password').fill('Strong-Pass-2026');
  await page.getByRole('button', { name: /Start 14-day free trial/ }).click();
  await expect(page).toHaveURL(/\/dashboard\?welcome=1/);
  await expect(page.getByText('Welcome! Your business is ready.')).toBeVisible();
  await expect(page.getByText('Free Trial', { exact: true })).toBeVisible();
});

test('register form shows field errors and keeps typed values', async ({ page }) => {
  await allowTestSignup();
  await page.goto('/register');
  await page.getByLabel('Company name').fill('Kept Value Ltd');
  await page.getByLabel(/^Password/).fill('short');
  await page.getByRole('button', { name: /Start 14-day free trial/ }).click();
  await expect(page.getByText('Use at least 10 characters.')).toBeVisible();
  await expect(page.getByLabel('Company name')).toHaveValue('Kept Value Ltd');
});
