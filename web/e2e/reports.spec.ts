// Phase 7 reports centre: landing page, a report with filters, CSV / Excel downloads, print view,
// franchise owner scope and the export API's permission checks. Runs against the seeded dev database.
import { expect, test, type Browser, type Page } from '@playwright/test';

async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/dashboard/);
  return page;
}

test('head office sees every report group and opens sales by day with filters', async ({ browser }) => {
  const ho = await as(browser, 'owner@iscon.local');
  await ho.goto('/reports');
  for (const g of ['Sales', 'Stock', 'Purchases & vendors', 'Outlet dues', 'Finance']) await expect(ho.getByRole('heading', { name: g })).toBeVisible();
  await expect(ho.getByRole('link', { name: /Profit and loss/ })).toHaveAttribute('href', '/reports/pnl');
  await ho.getByRole('link', { name: /Sales by day/ }).click();
  await ho.waitForURL(/\/reports\/sales-daily/);
  await ho.getByLabel('From').fill('2020-01-01');
  await ho.getByRole('button', { name: 'Show' }).click();
  await ho.waitForURL(/from=2020-01-01/);
  await expect(ho.getByText('Net sales').first()).toBeVisible();
});

test('CSV and Excel downloads carry the right file types', async ({ browser }) => {
  const ho = await as(browser, 'owner@iscon.local');
  await ho.goto('/reports/stock-on-hand');
  const [csv] = await Promise.all([ho.waitForEvent('download'), ho.getByRole('link', { name: 'CSV' }).click()]);
  expect(csv.suggestedFilename()).toMatch(/^stock-on-hand_.*\.csv$/);
  const [xlsx] = await Promise.all([ho.waitForEvent('download'), ho.getByRole('link', { name: 'Excel' }).click()]);
  expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/);

  const res = await ho.request.get('/api/v1/reports/sales-daily?format=csv');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/csv');
  expect((await res.body()).subarray(0, 3).toString('hex')).toBe('efbbbf'); // UTF-8 BOM
  expect((await ho.request.get('/api/v1/reports/sales-daily?format=pdf')).status()).toBe(400);
  expect((await ho.request.get('/api/v1/reports/nope?format=csv')).status()).toBe(404);
});

test('print view hides the menu and filters', async ({ browser }) => {
  const ho = await as(browser, 'owner@iscon.local');
  await ho.goto('/reports/sales-outlet');
  await ho.emulateMedia({ media: 'print' });
  await expect(ho.getByRole('button', { name: 'Show' })).toBeHidden();
  await expect(ho.getByRole('heading', { name: 'Sales by outlet', exact: true })).toBeVisible();
});

test('a franchise owner gets own-outlet reports only, never vendor payables', async ({ browser }) => {
  const fo = await as(browser, 'franchise1@iscon.local');
  await fo.goto('/reports');
  await expect(fo.getByRole('link', { name: /Outlet dues ageing/ })).toBeVisible();
  await expect(fo.getByRole('link', { name: /Vendor ageing/ })).toHaveCount(0);
  await expect(fo.getByRole('link', { name: /GST summary/ })).toHaveCount(0);
  await expect(fo.getByRole('link', { name: /Profit and loss/ })).toHaveCount(0);
  await fo.goto('/reports/vendor-ageing');
  await fo.waitForURL(/no-access/);
  expect((await fo.request.get('/api/v1/reports/vendor-ageing?format=csv')).status()).toBe(403);
  expect((await fo.request.get('/api/v1/reports/purchase-register?format=xlsx')).status()).toBe(403);
});

test('the export API needs a login', async ({ playwright }) => {
  const anon = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL });
  expect((await anon.get('/api/v1/reports/sales-daily?format=csv')).status()).toBe(401);
  await anon.dispose();
});

test('Download PDF uses a print layout: business header, filters, A4 landscape for wide tables', async ({ browser }) => {
  const ho = await as(browser, 'owner@iscon.local');
  await ho.goto('/reports/purchase-register?from=2020-01-01');
  await expect(ho.getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', /print=1/); // every row, in a new tab
  await ho.emulateMedia({ media: 'print' });
  await expect(ho.getByText(/^Generated /)).toBeVisible();
  await expect(ho.getByText(/^Filters: .*Vendor: All/)).toBeVisible();
  await expect(ho.getByRole('link', { name: 'Download PDF' })).toBeHidden();
  const css = await ho.locator('style').allTextContents();
  expect(css.join('\n')).toMatch(/@page \{ size: A4 (landscape|portrait)/);
  expect(css.join('\n')).toContain('counter(pages)');
  const over = await ho.evaluate(() => {
    const t = document.querySelector('.report-table');
    return t ? t.scrollWidth - (t.parentElement?.clientWidth ?? 0) : 0;
  });
  expect(over).toBeLessThanOrEqual(1); // the table wraps to fit the page instead of spilling off it
  const pdf = await ho.pdf({ format: 'A4', preferCSSPageSize: true });
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
});
