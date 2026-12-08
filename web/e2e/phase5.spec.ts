// Phase 5 outlet ordering → dues, end to end against the seeded dev database.
import { expect, test, type Browser, type Page } from '@playwright/test';
import postgres from 'postgres';

process.loadEnvFile('.env.local');
const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
test.afterAll(async () => { await db.end(); });

async function as(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/dashboard/);
  return page;
}
const idFrom = (url: string) => /([0-9a-f-]{36})/.exec(url)![1];

test('outlet orders → approve → pack & send → short receipt → invoice → payment checked → settled', async ({ browser }) => {
  test.setTimeout(150_000);
  const fr = await as(browser, 'franchise2@iscon.local');
  await fr.goto('/orders/new');
  await fr.getByLabel('Order for').selectOption({ label: '🛒 Bopal Cart' });
  await fr.getByRole('button', { name: 'Add item' }).first().click();
  const sheet = fr.getByRole('dialog');
  await sheet.getByLabel('Search items').fill('Puri');
  await sheet.getByRole('button', { name: /Puri/ }).first().click();
  await fr.getByLabel('Quantity').fill('4');
  await fr.getByLabel('Unit').selectOption({ label: 'Packet' });
  await fr.getByRole('button', { name: 'Place order' }).click();
  await fr.waitForURL(/\/orders\/[0-9a-f-]{36}/);
  const orderId = idFrom(fr.url());
  // Maker ≠ checker, and a franchisee cannot approve anyway.
  await expect(fr.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto(`/orders/${orderId}`);
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText(/Approved/).first()).toBeVisible();

  const wh = await as(browser, 'warehouse@iscon.local');
  await wh.goto(`/orders/${orderId}`);
  await wh.getByRole('button', { name: 'All packed as approved' }).click();
  await wh.getByRole('button', { name: 'Send to outlet' }).click();
  await expect(wh.getByText('On the way').first()).toBeVisible();

  // 3 of 4 packets arrive, 1 of them damaged → 2 billed.
  await fr.goto(`/orders/${orderId}`);
  await fr.getByLabel(/^Received/).fill('3');
  await fr.getByLabel('Damaged').fill('1');
  await fr.getByLabel(/What happened/).fill('1 packet missing, 1 torn');
  await fr.getByRole('button', { name: 'Confirm received' }).click();
  await expect(fr.getByText(/Invoice FI-/).first()).toBeVisible();
  const [inv] = await db`SELECT i.id, i.total::float, b.outstanding::float, l.qty::float AS qty FROM franchise_invoices i
    JOIN franchise_invoice_balances b ON b.invoice_id = i.id JOIN franchise_invoice_lines l ON l.invoice_id = i.id WHERE i.order_id = ${orderId}`;
  expect(inv.qty).toBe(2);
  expect(inv.outstanding).toBe(inv.total);
  const [n] = await db`SELECT count(*)::int AS c FROM notifications WHERE dedupe_key = ${'fo:' + orderId + ':issues'}`;
  expect(n.c).toBe(1);

  // Franchisee reports the payment; it does not count until accounts confirms it.
  await fr.goto('/dues/payments/new?outlet=' + (await db`SELECT outlet_id FROM franchise_orders WHERE id = ${orderId}`)[0].outlet_id);
  await fr.getByLabel(/Amount paid/).fill(String(inv.total));
  await fr.getByLabel(/UPI ref no/).fill(`E2E${Date.now()}`);
  await fr.getByRole('button', { name: 'Send payment details' }).click();
  await fr.waitForURL(/\/dues\/payments\/[0-9a-f-]{36}/);
  const payId = idFrom(fr.url());
  await expect(fr.getByText('Being checked').first()).toBeVisible();
  expect((await db`SELECT outstanding::float FROM franchise_invoice_balances WHERE invoice_id = ${inv.id}`)[0].outstanding).toBe(inv.total);
  await expect(fr.getByRole('button', { name: 'Yes, received' })).toHaveCount(0);

  const acc = await as(browser, 'accounts@iscon.local');
  await acc.goto(`/dues/payments/${payId}`);
  await acc.getByRole('button', { name: 'Yes, received' }).click();
  await acc.getByRole('dialog').getByRole('button', { name: 'Yes, received' }).click();
  await expect.poll(async () => (await db`SELECT outstanding::float FROM franchise_invoice_balances WHERE invoice_id = ${inv.id}`)[0].outstanding).toBe(0);

  // The franchisee never sees vendor payables.
  await fr.goto('/payments');
  await expect(fr).not.toHaveURL(/\/payments$/);
});

test('Phase 5 pages render for each role', async ({ browser }) => {
  for (const [email, pages] of [
    ['owner@iscon.local', ['/orders', '/orders?tab=approve', '/dues', '/dues?tab=invoices', '/dues?tab=payments', '/dues/payments/new', '/franchise-owners']],
    ['franchise1@iscon.local', ['/orders', '/orders/new', '/dues', '/dues?tab=payments', '/dues/payments/new']],
    ['warehouse@iscon.local', ['/orders', '/orders?tab=pack']],
  ] as const) {
    const p = await as(browser, email);
    for (const url of pages) {
      const r = await p.goto(url);
      expect(r?.status(), url).toBeLessThan(400);
      await expect(p.locator('body'), url).not.toContainText(/Application error|Coming in Phase 5/);
    }
    await p.context().close();
  }
});
