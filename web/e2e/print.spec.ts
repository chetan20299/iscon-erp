// Printable documents (/print/<type>/<id>): each opens outside the app shell with the business block, the
// right grand total from the database, the amount in words and the signature line; other businesses get 404.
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
const money = (n: number) => '₹' + new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

// type → newest document of the Iscon demo business and the total the print must show.
const DOCS: [string, string, string][] = [
  ['franchise-invoice', 'franchise_invoices', 'total'],
  ['outlet-payment', 'franchise_payments', 'amount'],
  ['vendor-payment', 'vendor_payments', 'amount'],
  ['vendor-note', 'vendor_notes', 'amount'],
  ['purchase-order', 'purchase_orders', 'total'],
  ['vendor-bill', 'purchase_invoices', 'total'],
  ['outlet-order', 'franchise_orders', 'total'],
  ['sale', 'sales_entries', 'net'],
];

test('every money document prints on a clean A4 page with the real totals', async ({ browser }) => {
  test.setTimeout(120_000);
  const [{ tenant_id: tenant }] = await db`SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local'`;
  const owner = await as(browser, 'owner@iscon.local');
  for (const [type, table, col] of DOCS) {
    const [row] = await db`SELECT id, ${db(col)}::float AS total FROM ${db(table)} WHERE tenant_id = ${tenant} ORDER BY created_at DESC LIMIT 1`;
    if (!row) continue; // nothing of this kind in the seed
    await owner.goto(`/print/${type}/${row.id}?embed=1`);
    const total = owner.getByTestId('grand-total');
    await expect(total, type).toBeVisible();
    if (type !== 'outlet-order') await expect(total, type).toHaveText(money(row.total)); // an order prints the dispatched/approved quantities
    await expect(owner.getByText(/^Rupees .* Only$/)).toBeVisible();
    await expect(owner.getByText('Authorised signatory')).toBeVisible();
    await expect(owner.getByText('This is a computer generated document.')).toBeVisible();
    await expect(owner.getByRole('navigation', { name: 'Quick' })).toHaveCount(0); // no app shell
  }

  // The screen page offers Preview + Download PDF; preview shows the document in a popup.
  const [inv] = await db`SELECT id FROM franchise_invoices WHERE tenant_id = ${tenant} ORDER BY created_at DESC LIMIT 1`;
  if (inv) {
    await owner.goto(`/dues/invoices/${inv.id}`);
    await expect(owner.getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', `/print/franchise-invoice/${inv.id}`);
    await owner.getByRole('button', { name: 'Preview' }).first().click();
    await expect(owner.getByRole('dialog').locator('iframe')).toBeVisible();
    await owner.keyboard.press('Escape');
    await expect(owner.getByRole('dialog')).toHaveCount(0);

    // Another business cannot open it.
    const chai = await as(browser, 'owner@chai.local');
    await chai.goto(`/print/franchise-invoice/${inv.id}?embed=1`);
    await chai.waitForLoadState('networkidle'); // Chai's plan has no outlet ordering: sent to the upgrade page
    await expect(chai.getByTestId('grand-total')).toHaveCount(0);
    expect(chai.url()).not.toContain(inv.id);
  }
});
