// Phase 7 expenses and P&L, end to end against the seeded dev database. Written for the lead's integration run.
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
const confirmIn = (p: Page, name: string) => p.locator('dialog[open]').getByRole('button', { name });

test('outlet manager adds an expense with a bill photo; duplicate asks first; accounts approves it', async ({ browser }) => {
  const om = await as(browser, 'outlet1@iscon.local');
  const paidTo = `E2E Plumber ${Date.now()}`;
  const fill = async () => {
    await om.goto('/expenses/new');
    await expect(om.getByLabel('Place')).toHaveValue(/^outlet:/); // own outlet only, no head office
    await expect(om.getByLabel('Place').locator('option')).toHaveCount(1);
    await om.getByLabel('Amount paid ₹').fill('2750');
    await om.getByText('Repairs', { exact: true }).click();
    await om.getByLabel('Paid to').fill(paidTo);
    await om.getByLabel('Bill photo').setInputFiles({ name: 'bill.png', mimeType: 'image/png',
      buffer: Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') });
  };
  await fill();
  await om.getByRole('button', { name: 'Save expense' }).click();
  await om.waitForURL(/\/expenses\/[0-9a-f-]{36}/);
  const id = idFrom(om.url());
  await expect(om.getByText('Waiting for approval').first()).toBeVisible();
  await expect(om.getByRole('button', { name: 'Approve' })).toHaveCount(0); // maker cannot approve
  const [e] = await db`SELECT status, amount::float, bill_document_id IS NOT NULL AS bill FROM expenses WHERE id = ${id}`;
  expect(e).toEqual({ status: 'pending', amount: 2750, bill: true });

  await fill();
  await om.getByRole('button', { name: 'Save expense' }).click();
  await expect(om.getByText('Already entered?')).toBeVisible();
  await expect(om.getByLabel(/this is a different expense/)).toBeVisible();

  const acc = await as(browser, 'accounts@iscon.local');
  await acc.goto('/expenses?tab=approve');
  await acc.goto(`/expenses/${id}`);
  await acc.getByRole('button', { name: 'Approve' }).click();
  await confirmIn(acc, 'Approve').click();
  await expect(acc.getByText('Approved', { exact: true }).first()).toBeVisible();
  await acc.getByRole('textbox', { name: 'Note' }).fill('E2E: entered for the wrong cart');
  await acc.getByRole('button', { name: 'Reverse' }).click();
  await confirmIn(acc, 'Reverse').click();
  await expect(acc.getByText('Reversed', { exact: true }).first()).toBeVisible();
  const [r] = await db`SELECT status, reversal_note FROM expenses WHERE id = ${id}`;
  expect(r).toEqual({ status: 'reversed', reversal_note: 'E2E: entered for the wrong cart' });
});

test('expenses page tabs and tiles; P&L is head office only', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto('/expenses');
  for (const t of ['This month (approved)', 'To approve', 'Over budget']) await expect(owner.getByText(t, { exact: true }).first()).toBeVisible();
  for (const tab of ['To approve', 'Monthly', 'Budgets']) {
    await owner.getByRole('link', { name: tab, exact: true }).click();
    await expect(owner.getByRole('link', { name: tab, exact: true })).toHaveAttribute('aria-current', 'page');
  }
  await owner.goto('/reports/pnl');
  await expect(owner.getByRole('heading', { name: 'Profit and loss' })).toBeVisible();
  for (const l of ['Total income', 'Gross margin', 'Net profit']) await expect(owner.getByText(l, { exact: true }).first()).toBeVisible();
  await owner.getByLabel('Period').selectOption('last');
  await owner.getByRole('button', { name: 'Show' }).click();
  await expect(owner).toHaveURL(/period=last/);

  const fo = await as(browser, 'franchise1@iscon.local');
  await fo.goto('/reports/pnl');
  await expect(fo).toHaveURL(/no-access|upgrade/);
});

test('no sideways scroll on the expense screens from 320px', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  for (const w of [320, 768, 1920]) {
    await owner.setViewportSize({ width: w, height: 900 });
    for (const path of ['/expenses', '/expenses/new', '/expenses?tab=budgets', '/reports/pnl']) {
      await owner.goto(path);
      const over = await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
    }
  }
});

test('head office adds, renames and turns off an expense category; outlet staff do not see the tab', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  const name = `E2E Cat ${Date.now()}`;
  await owner.goto('/expenses?tab=categories');
  await owner.getByLabel('Category name').fill(name);
  await owner.getByRole('button', { name: 'Add category' }).click();
  await expect(owner.getByLabel(`Name of ${name}`)).toBeVisible();
  await owner.getByLabel(`Name of ${name}`).fill(`${name} renamed`);
  await owner.getByLabel(`Name of ${name}`).locator('xpath=ancestor::form').getByRole('button', { name: 'Rename' }).click();
  await expect(owner.getByLabel(`Name of ${name} renamed`)).toBeVisible();
  const row = owner.locator('li', { has: owner.getByLabel(`Name of ${name} renamed`) });
  await row.getByRole('button', { name: 'Turn off' }).click();
  await confirmIn(owner, 'Turn off').click();
  await expect(row.getByText('Off', { exact: true })).toBeVisible();
  const [c] = await db`SELECT status FROM expense_categories WHERE name = ${`${name} renamed`}`;
  expect(c.status).toBe('archived');

  const om = await as(browser, 'outlet1@iscon.local');
  await om.goto('/expenses');
  await expect(om.getByRole('link', { name: 'Categories', exact: true })).toHaveCount(0);
});

test('bill added after saving; the maker is told when it is approved', async ({ browser }) => {
  const om = await as(browser, 'outlet1@iscon.local');
  const paidTo = `E2E No Bill ${Date.now()}`;
  await om.goto('/expenses/new');
  await om.getByLabel('Amount paid ₹').fill('1234');
  await om.getByText('Repairs', { exact: true }).click();
  await om.getByLabel('Paid to').fill(paidTo);
  await om.getByRole('button', { name: 'Save expense' }).click();
  await om.waitForURL(/\/expenses\/[0-9a-f-]{36}/);
  const id = idFrom(om.url());
  await expect(om.getByText('Add the bill photo')).toBeVisible();
  await om.getByLabel('Photo or PDF').setInputFiles({ name: 'bill.png', mimeType: 'image/png',
    buffer: Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex') });
  await om.getByRole('button', { name: 'Upload' }).click();
  await expect(om.getByText('Bill added.').first()).toBeVisible();
  await expect.poll(async () => (await db`SELECT bill_document_id IS NOT NULL AS b FROM expenses WHERE id = ${id}`)[0].b).toBe(true);

  const acc = await as(browser, 'accounts@iscon.local');
  await acc.goto(`/expenses/${id}`);
  await acc.getByRole('button', { name: 'Approve' }).click();
  await confirmIn(acc, 'Approve').click();
  await expect(acc.getByText('Approved', { exact: true }).first()).toBeVisible();
  await om.goto('/notifications');
  await expect(om.getByText(/Your expense EXP-\d+ was approved/).filter({ visible: true }).first()).toBeVisible();
});

test('lock date in Settings blocks a backdated expense with a clear message', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  const [t] = await db`SELECT id, lock_date FROM tenants WHERE id = (SELECT tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local')`;
  const yesterday = new Date(Date.now() + 5.5 * 3600e3 - 86400e3).toISOString().slice(0, 10);
  try {
    await owner.goto('/settings');
    await owner.getByLabel('No changes on or before this date').fill(yesterday);
    await owner.getByRole('button', { name: 'Save lock date' }).click();
    await expect(owner.getByText('Lock date saved.').first()).toBeVisible();
    await owner.goto('/expenses/new');
    await owner.getByLabel('Date').fill(yesterday);
    await owner.getByLabel('Amount paid ₹').fill('500');
    await owner.getByText('Repairs', { exact: true }).click();
    await owner.getByLabel('Paid to').fill(`E2E Locked ${Date.now()}`);
    await owner.getByRole('button', { name: 'Save expense' }).click();
    await expect(owner.getByText('This date is locked; ask head office.').first()).toBeVisible();
  } finally {
    await db`UPDATE tenants SET lock_date = ${t.lock_date} WHERE id = ${t.id}`;
  }
});
