// Edge cases: 404s (unknown route, malformed id, another tenant's id), the offline banner and offline saves,
// and infinite scroll on a long list at phone and laptop widths.
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import { markTestBusinessesDemo } from './helpers';

async function login(page: Page, email = 'owner@iscon.local') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/dashboard|platform/);
}

let foreignProduct = '';
test.beforeAll(async () => {
  process.loadEnvFile('.env.local');
  const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
  const [r] = await db`SELECT p.id FROM products p JOIN memberships m ON m.tenant_id = p.tenant_id JOIN users u ON u.id = m.user_id
    WHERE u.email = 'owner@chai.local' LIMIT 1`;
  foreignProduct = r?.id ?? '';
  await db.end();
});

test.describe('404', () => {
  test('unknown route shows the branded page with a way home', async ({ page }) => {
    await login(page);
    const res = await page.goto('/this-page-does-not-exist');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Go to home' }).click();
    await page.waitForURL(/dashboard/);
  });

  test('malformed ids never cause a server error', async ({ page }) => {
    await login(page);
    for (const path of ['/orders/not-a-uuid', '/orders/' + '-'.repeat(36), '/products/' + '0'.repeat(36), '/vendors/%27%20OR%201=1', '/stock/movements/123']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Page not found' }), path).toBeVisible();
      await expect(page.getByText(/could not load|Something went wrong/i), path).toHaveCount(0);
      // Shown inside the app shell: the menu is still there.
      await expect(page.getByRole('navigation').first(), path).toBeVisible();
    }
  });

  test("another tenant's id is a 404, not a leak", async ({ page }) => {
    test.skip(!foreignProduct, 'needs the seeded Chai tenant');
    await login(page);
    await page.goto(`/products/${foreignProduct}`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });
});

test('offline: banner shows, saves are blocked, and it clears when back online', async ({ page, context }) => {
  await login(page);
  await page.goto('/vendors/new');
  await context.setOffline(true);
  await expect(page.getByText(/You are offline/).first()).toBeVisible();
  const save = page.locator('button[type="submit"]').last();
  await expect(save).toBeDisabled();
  await expect(save).toContainText(/not saved/i);
  await context.setOffline(false);
  await expect(page.getByText('Back online. You can save again.')).toBeVisible();
  await expect(save).toBeEnabled();
});

for (const width of [375, 1280]) {
  test(`infinite scroll loads the next 10 rows at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await login(page);
    await page.goto('/audit'); // the seeded audit trail is long
    const footer = page.getByText(/Showing \d[\d,]* of [\d,]+\+? entries/);
    await expect(footer).toHaveText(/Showing 10 of/);
    const rows = page.locator('[data-row]:visible');
    await expect(rows).toHaveCount(10);
    // Scroll to the end of the loaded rows: the row at ~80% comes into view and the next page loads.
    for (let i = 0; i < 3; i++) {
      if (width >= 768) await page.locator('[data-scroll-root]').evaluate((el) => el.scrollTo(0, el.scrollHeight));
      else await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(300);
    }
    await expect(footer).not.toHaveText(/Showing 10 of/);
    const n = Number((await footer.innerText()).match(/Showing (\d+)/)![1]);
    expect(n).toBeGreaterThanOrEqual(20);
    await expect(rows).toHaveCount(n);
    // No duplicate rows after several loads.
    const ids = await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-row')));
    expect(new Set(ids).size).toBe(ids.length);
  });
}

test('the Load more button works without scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 4000 }); // tall window: may auto-load, so just check the count only grows
  await login(page);
  await page.goto('/audit');
  const footer = page.getByText(/Showing \d[\d,]* of [\d,]+\+? entries/);
  const before = Number((await footer.innerText()).match(/Showing (\d+)/)![1]);
  const more = page.getByRole('link', { name: 'Load more' });
  if (await more.isVisible()) await more.click();
  await expect.poll(async () => Number((await footer.innerText()).match(/Showing (\d+)/)![1])).toBeGreaterThan(before);
});

test('a short list says all rows are shown', async ({ page }) => {
  await login(page);
  await page.goto('/warehouses');
  await expect(page.getByText(/All \d+ warehouses shown/)).toBeVisible();
});

test('mouse wheel scrolls only the area under the pointer (sidebar vs page)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 }); // short window: both the menu and the page can scroll
  await login(page);
  await page.goto('/products');
  const side = page.getByRole('navigation', { name: 'Main' });
  const main = page.locator('[data-scroll-root]');
  const top = () => Promise.all([side.evaluate((e) => e.scrollTop), main.evaluate((e) => e.scrollTop)]);

  // Wheel over the page: only the page moves.
  await main.hover();
  await page.mouse.wheel(0, 2000);
  await expect.poll(async () => (await top())[1]).toBeGreaterThan(0);
  expect((await top())[0]).toBe(0);

  // Wheel over the menu, even past its end: the page does not move.
  const before = (await top())[1];
  await side.hover();
  await page.mouse.wheel(0, 4000);
  await expect.poll(async () => (await top())[0]).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect((await top())[1]).toBe(before);
});

// Lists that used page links: stock (one place, low stock, expiring) and platform customers now scroll infinitely.
test('stock tabs scroll infinitely with no page links', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await login(page);
  for (const url of ['/stock?tab=low', '/stock?tab=expiry']) {
    await page.goto(url);
    await expect(page.getByRole('navigation', { name: 'Pages' })).toHaveCount(0);
    // Either a short list ("All N … shown"), an empty state, or "Showing 10 of N" with Load more.
    await expect(page.getByText(/All [\d,]+ (items|batches) shown|Showing 10 of [\d,]+ (items|batches)|Nothing here yet/)).toBeVisible();
  }
  // One place: the first warehouse chip.
  await page.goto('/stock');
  await page.getByRole('navigation', { name: 'Location' }).getByRole('link').nth(1).click();
  await expect(page.getByText(/All [\d,]+ items shown|Showing 10 of [\d,]+ items|Nothing here yet/)).toBeVisible();
  const more = page.getByRole('link', { name: 'Load more' });
  if (await more.isVisible()) {
    await more.click();
    await expect(page.getByText(/Showing (1\d|20) of|All [\d,]+ items shown/)).toBeVisible();
    const ids = await page.locator('[data-row]:visible').evaluateAll((els) => els.map((e) => e.getAttribute('data-row')));
    expect(new Set(ids).size).toBe(ids.length);
  }
});

test('platform customers: infinite list of expandable cards', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await markTestBusinessesDemo();
  await login(page, 'admin@platform.local');
  await page.goto('/platform/tenants');
  await expect(page.getByRole('navigation', { name: 'Pages' })).toHaveCount(0);
  const footer = page.getByText(/Showing [\d,]+ of [\d,]+ customers|All [\d,]+ customers shown/);
  await expect(footer).toBeVisible();
  const first = page.locator('[data-row]').first();
  await first.locator('summary').click();
  await expect(first.getByRole('heading', { name: 'Subscription' })).toBeVisible();
  for (let i = 0; i < 3; i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(300); }
  const ids = await page.locator('[data-row]').evaluateAll((els) => els.map((e) => e.getAttribute('data-row')));
  expect(new Set(ids).size).toBe(ids.length);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
