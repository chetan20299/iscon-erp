// Phase 3 stock workflows against the seeded dev database.
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

process.loadEnvFile('.env.local');
const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
test.afterAll(async () => { await db.end(); });

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/dashboard/);
}
async function pick(page: Page, item: string) {
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Search items').fill(item);
  await sheet.getByRole('button', { name: new RegExp(item) }).first().click();
}

test('stock in → posted entry → reverse once', async ({ page }) => {
  await login(page, 'owner@iscon.local');
  const ref = `E2E-${Date.now()}`;
  await page.goto('/stock/in');
  await expect(page.getByLabel(/Stock goes into/)).toContainText('Ahmedabad Central Kitchen');
  await page.getByLabel('Bill / challan no.').fill(ref);
  await pick(page, 'Black salt');
  await page.getByLabel('Quantity').fill('2');
  // A double tap must not post twice (button locks while saving; the idempotency key catches retries).
  await page.getByRole('button', { name: 'Save stock in' }).dblclick();
  await page.waitForURL(/\/stock\/movements\/[0-9a-f-]+\?posted=1/);
  await expect(page.getByRole('heading', { name: /IN-\d+/ })).toBeVisible();
  const [{ n }] = await db`SELECT count(*)::int AS n FROM stock_movements WHERE reference = ${ref}`;
  expect(n).toBe(1);

  await page.getByLabel('Why reverse it?').fill('E2E test entry');
  await page.getByRole('button', { name: 'Reverse this entry' }).click();
  await page.getByRole('button', { name: 'Yes, reverse it' }).click();
  await page.waitForURL(/posted=1/);
  await expect(page.getByRole('heading', { name: /REV-\d+/ })).toBeVisible();
  const [{ r }] = await db`SELECT count(*)::int AS r FROM stock_movements m JOIN stock_movements o ON o.id = m.reverses_movement_id WHERE o.reference = ${ref}`;
  expect(r).toBe(1);
});

test('wastage more than available is refused with a clear message', async ({ page }) => {
  await login(page, 'outlet1@iscon.local');
  await page.goto('/stock/out?kind=wastage');
  await page.getByLabel('Reason').selectOption({ label: 'Spoiled / gone bad' });
  await pick(page, 'Paper plates');
  await page.getByLabel('Quantity').fill('999999');
  await page.getByRole('button', { name: 'Save wastage' }).click();
  // Checked on the phone first (no round trip); the server refuses it too (see tests/inventory.test.ts).
  await expect(page.getByText(/Only [\d,.]+ pcs available here/).first()).toBeVisible();
  await expect(page).toHaveURL(/\/stock\/out/);
});

test('outlet staff only see their own outlet, never a warehouse', async ({ page }) => {
  await login(page, 'outlet1@iscon.local');
  await page.goto('/stock/out?kind=wastage');
  const options = await page.getByLabel('Location').locator('option').allTextContents();
  expect(options.join(' ')).not.toMatch(/Central Kitchen|Warehouse/i);
  await page.goto('/stock');
  await expect(page.getByRole('link', { name: 'Transfer' })).toHaveCount(0);
});

test('outlet stock count posts a count entry', async ({ page }) => {
  await login(page, 'outlet1@iscon.local');
  await page.goto('/stock/count');
  await page.getByLabel('Counted Paper plates').fill('300');
  await page.getByRole('button', { name: /Submit count \(1\)/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Submit count' }).click();
  await page.waitForURL(/posted=1/);
  await expect(page.getByRole('heading', { name: /CNT-\d+/ })).toBeVisible();
});

test('history pages and a tapped row stays highlighted', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page, 'owner@iscon.local');
  await page.goto('/products');
  // 10 rows first; scrolling down loads the next 10 (infinite scroll).
  await expect(page.getByText(/Showing 10 of \d+ products/)).toBeVisible();
  await page.locator('tbody tr').last().scrollIntoViewIfNeeded();
  await expect(page.getByText(/Showing 20 of \d+ products|All \d+ products shown/)).toBeVisible();
  const row = page.locator('tbody tr').first();
  await row.locator('td').nth(2).click();
  await page.waitForURL(/\/products\/[0-9a-f-]+/);
  await page.goBack();
  await expect(page.locator('tbody tr[data-selected]')).toHaveCount(1);
});
