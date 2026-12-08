// Phase 4 purchasing → payables, end to end against the seeded dev database.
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
async function pick(page: Page, item: string) {
  await page.getByRole('button', { name: 'Add item' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Search items').fill(item);
  await sheet.getByRole('button', { name: new RegExp(item) }).first().click();
}
const idFrom = (url: string) => /([0-9a-f-]{36})/.exec(url)![1];

test('request → approve → order → partial receipt → bill → payment → settled', async ({ browser }) => {
  test.setTimeout(120_000);
  const pm = await as(browser, 'purchase@iscon.local');
  await pm.goto('/purchases/requests/new');
  await pick(pm, 'Black salt');
  await pm.getByLabel('Quantity').fill('10');
  await pm.getByRole('button', { name: 'Send for approval' }).click();
  await pm.waitForURL(/\/purchases\/requests\/[0-9a-f-]{36}/);
  const requestId = idFrom(pm.url());

  // Maker ≠ checker: the buyer sees no Approve button on their own request.
  await expect(pm.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto(`/purchases/requests/${requestId}`);
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText('Approved').first()).toBeVisible();

  await pm.goto(`/purchases/orders/new?request=${requestId}`);
  await pm.getByLabel('Vendor').selectOption({ label: 'Ambica Masala Traders' });
  await pm.getByRole('button', { name: 'Create order' }).click();
  await pm.waitForURL(/\/purchases\/orders\/[0-9a-f-]{36}/);
  const orderId = idFrom(pm.url());
  const [po] = await db`SELECT status, total FROM purchase_orders WHERE id = ${orderId}`;
  expect(po.status).toBe('approved'); // approved request + under the two-approver limit
  expect(Number(po.total)).toBe(420); // 10 kg × ₹40 + 5% GST

  // Warehouse receives 6 of 10, 1 rejected as damaged → 5 accepted, order partly received.
  const wh = await as(browser, 'warehouse@iscon.local');
  await wh.goto(`/purchases/receipts/new?order=${orderId}`);
  await wh.getByLabel(/^Received [(]/).first().fill('6');
  await wh.getByLabel('Rejected').first().fill('1');
  await wh.getByLabel(/Why rejected/).first().selectOption({ index: 1 });
  await wh.getByRole('button', { name: /Save goods receipt/ }).click();
  await wh.waitForURL(/\/purchases\/receipts\/[0-9a-f-]{36}/);
  const [o2] = await db`SELECT status FROM purchase_orders WHERE id = ${orderId}`;
  expect(o2.status).toBe('partly_received');
  const [g] = await db`SELECT sum(accepted_qty)::float AS a, sum(rejected_qty)::float AS r FROM goods_receipt_lines l JOIN goods_receipts g ON g.id = l.receipt_id WHERE g.order_id = ${orderId}`;
  expect(g).toEqual({ a: 5, r: 1 });

  // Accounts enters the vendor bill; the same bill number again is refused.
  const acc = await as(browser, 'accounts@iscon.local');
  const billNo = `E2E/${Date.now()}`;
  await acc.goto(`/purchases/bills/new?order=${orderId}`);
  await acc.getByLabel('Vendor bill no.').fill(billNo);
  await acc.getByRole('button', { name: 'Save bill' }).click();
  await acc.waitForURL(/\/purchases\/bills\/[0-9a-f-]{36}/);
  const billId = idFrom(acc.url());
  const [{ vendor_id: vendorId }] = await db`SELECT vendor_id FROM purchase_orders WHERE id = ${orderId}`;
  await acc.goto(`/purchases/bills/new?vendor=${vendorId}`);
  await acc.getByLabel('Vendor bill no.').fill(billNo.toLowerCase().replace('/', '-')); // normalised: same number
  await acc.getByRole('button', { name: /Add a service/ }).click();
  await acc.getByLabel('Description').fill('Freight');
  await acc.getByLabel(/^Rate/).fill('100');
  await acc.getByRole('button', { name: 'Save bill' }).click();
  await expect(acc.getByText(/already entered for this financial year/).first()).toBeVisible();

  // Pay the bill in full; a double tap posts once.
  const ref = `UTR${Date.now()}`;
  await acc.goto(`/payments/new?vendor=${vendorId}&bill=${billId}`);
  await acc.getByLabel(/UPI ref no/).fill(ref);
  await acc.getByRole('button', { name: /Save payment/ }).dblclick();
  // Same vendor + amount + date as an earlier run: the app asks first (by design), then saves once.
  const dup = acc.getByLabel('Yes, this is a different payment');
  await Promise.race([acc.waitForURL(/\/payments\/[0-9a-f-]{36}/), dup.waitFor()]);
  if (await dup.isVisible()) { await dup.check(); await acc.getByRole('button', { name: /Save payment/ }).click(); }
  await acc.waitForURL(/\/payments\/[0-9a-f-]{36}/);
  const [{ n }] = await db`SELECT count(*)::int AS n FROM vendor_payments WHERE reference = ${ref}`;
  expect(n).toBe(1);
  const [bal] = await db`SELECT outstanding::float AS o FROM purchase_invoice_balances WHERE invoice_id = ${billId}`;
  expect(bal.o).toBe(0);
});

test('big order needs two different approvers', async ({ browser }) => {
  test.setTimeout(90_000);
  const pm = await as(browser, 'purchase@iscon.local');
  await pm.goto('/purchases/orders/new');
  await pm.getByLabel('Vendor').selectOption({ label: 'Gujarat Packaging Co.' });
  await pick(pm, 'Paper plates');
  await pm.getByLabel('Quantity').fill('700'); // 700 × ₹85 = ₹59,500 + GST → above ₹50,000
  await pm.getByRole('button', { name: 'Send for approval' }).click();
  await pm.waitForURL(/\/purchases\/orders\/[0-9a-f-]{36}/);
  const orderId = idFrom(pm.url());
  expect((await db`SELECT approvals_needed FROM purchase_orders WHERE id = ${orderId}`)[0].approvals_needed).toBe(2);

  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto(`/purchases/orders/${orderId}`);
  await owner.getByRole('button', { name: 'Approve' }).click();
  await expect(owner.getByText(/Approved/).first()).toBeVisible();
  expect((await db`SELECT status FROM purchase_orders WHERE id = ${orderId}`)[0].status).toBe('pending_approval');
  await owner.reload();
  await expect(owner.getByRole('button', { name: 'Approve' })).toHaveCount(0); // same person cannot give level 2

  const ops = await as(browser, 'ops@iscon.local');
  await ops.goto(`/purchases/orders/${orderId}`);
  await ops.getByRole('button', { name: 'Approve' }).click();
  await expect.poll(async () => (await db`SELECT status FROM purchase_orders WHERE id = ${orderId}`)[0].status).toBe('approved');
});

test('new phase 4 pages render for each role', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const [email, paths] of [
    ['owner@iscon.local', ['/purchases', '/purchases?tab=bills', '/purchases?tab=receipts', '/payments', '/payments?tab=vendors', '/payments?tab=notes', '/notifications', '/settings', '/dashboard']],
    ['accounts@iscon.local', ['/payments', '/payments?tab=payments', '/notifications', '/dashboard']],
    ['warehouse@iscon.local', ['/purchases', '/dashboard']],
  ] as const) {
    const page = await as(browser, email);
    for (const p of paths) {
      await page.goto(p);
      await expect(page.locator('main')).toBeVisible();
      await expect(page.getByText(/Something went wrong|Page not found/)).toHaveCount(0);
    }
    // Detail pages from the seeded data.
    if (email === 'owner@iscon.local') {
      for (const [table, base] of [['purchase_orders', '/purchases/orders/'], ['purchase_invoices', '/purchases/bills/'], ['goods_receipts', '/purchases/receipts/'],
        ['vendor_payments', '/payments/'], ['vendor_notes', '/payments/notes/'], ['purchase_requests', '/purchases/requests/']] as const) {
        const [r] = await db`SELECT id FROM ${db(table)} ORDER BY created_at LIMIT 1`;
        await page.goto(base + r.id);
        await expect(page.getByText(/Something went wrong|Page not found/)).toHaveCount(0);
      }
      const [v] = await db`SELECT id FROM vendors WHERE name = 'Ambica Masala Traders'`;
      await page.goto(`/vendors/${v.id}/ledger`);
      await expect(page.getByText(/Something went wrong|Page not found/)).toHaveCount(0);
      await page.goto(`/vendors/${v.id}`);
      await expect(page.getByText('We owe now')).toBeVisible();
    }
  }
});

test('cron reminders: secret required, repeat run creates nothing', async ({ request }) => {
  expect((await request.get('/api/cron/reminders')).status()).toBe(401);
  expect((await request.get('/api/cron/reminders', { headers: { authorization: 'Bearer wrong-secret-value-123' } })).status()).toBe(401);
  const ok = await request.get('/api/cron/reminders', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  expect(ok.status()).toBe(200);
  const again = await (await request.get('/api/cron/reminders', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } })).json();
  expect(again.created).toBe(0);
});
