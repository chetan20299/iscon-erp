// Phase 6 recipes, sales entry, file import and POS API, end to end against the seeded dev database.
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
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

test('outlet manager enters the day’s sales; money must match; recipe use is stored', async ({ browser }) => {
  const om = await as(browser, 'outlet1@iscon.local');
  await om.goto('/sales/new');
  await om.getByLabel('Panipuri (6 pcs)', { exact: true }).fill('5');
  await om.getByRole('button', { name: 'One more Sev puri' }).click();
  await om.getByRole('button', { name: 'One more Sev puri' }).click(); // 5 × 40 + 2 × 60 = 320
  await om.getByLabel('UPI ₹').fill('100');
  await om.getByRole('button', { name: /^Save sales/ }).click();
  await expect(om.getByText(/must add up to/).first()).toBeVisible(); // ₹220 not accounted: not sent
  await om.getByRole('button', { name: /Rest .* in Cash/ }).click();
  await om.getByRole('button', { name: /^Save sales/ }).click();
  await om.waitForURL(/\/sales\/[0-9a-f-]{36}/);
  const [e] = await db`SELECT net::float, cash::float, upi::float, source, (SELECT count(*)::int FROM sales_consumption c WHERE c.entry_id = e.id) AS used
    FROM sales_entries e WHERE id = ${idFrom(om.url())}`;
  expect(e).toEqual({ net: 320, cash: 220, upi: 100, source: 'manual', used: expect.any(Number) });
  expect(e.used).toBeGreaterThan(3);
});

test('a recipe change makes a new version; the old one is kept', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  const [p] = await db`SELECT id FROM products WHERE name = 'Papdi chaat'`;
  const [{ v }] = await db`SELECT coalesce(max(version), 0)::int AS v FROM recipes WHERE product_id = ${p.id}`;
  await owner.goto(`/recipes/${p.id}`);
  await owner.getByLabel('Quantity').last().fill(String(10 + v)); // a different amount each run
  await owner.getByRole('button', { name: 'Save recipe' }).click();
  await expect(owner.getByText(`Version ${v + 1}`).first()).toBeVisible();
  const rows = await db`SELECT version, status FROM recipes WHERE product_id = ${p.id} ORDER BY version`;
  expect(rows.filter((r) => r.status === 'active')).toHaveLength(1);
  expect(rows.at(-1)).toMatchObject({ version: v + 1, status: 'active' });
});

test('CSV import posts once; the same file again adds nothing; a bad row imports nothing', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  const tag = Date.now();
  const csv = `date,outlet,item,qty,rate,bill\n${today()},OUT-005,Panipuri (6 pcs),7,,IMP-${tag}\n${today()},OUT-005,Bhel puri,3,45,IMP-${tag}\n`;
  const upload = async (body: string) => {
    await owner.goto('/sales/import');
    await owner.getByLabel(/Sales file/).setInputFiles({ name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from(body) });
    await owner.getByRole('button', { name: 'Import sales' }).click();
  };
  await upload(csv);
  await expect(owner.getByText(/Sales entries imported: 1\./)).toBeVisible();
  await upload(csv);
  await expect(owner.getByText(/Sales entries imported: 0\. Already there \(skipped\): 1/)).toBeVisible();
  const [e] = await db`SELECT net::float, other::float FROM sales_entries WHERE external_ref = ${'IMP-' + tag}`;
  expect(e).toEqual({ net: 415, other: 415 }); // 7 × 40 + 3 × 45, no payment split in the file
  await upload(`date,outlet,item,qty\n${today()},OUT-005,Bhel puri,2\n${today()},OUT-005,Pizza,1\n`);
  await expect(owner.getByText(/Row 3: item “Pizza” is not on the menu/).first()).toBeVisible();
});

test('POS API: key made once, bill posted once, wrong key refused, revoked key refused', async ({ browser, request }) => {
  // The demo business is on Professional; POS access is an Enterprise feature. Lend it for this test only.
  const [plan] = await db`SELECT p.id, p.features FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
    JOIN memberships m ON m.tenant_id = s.tenant_id JOIN users u ON u.id = m.user_id WHERE u.email = 'owner@iscon.local' AND s.status IN ('trialing','active','past_due','grace') ORDER BY s.created_at DESC LIMIT 1`;
  const had = (plan.features as string[]).includes('api_access');
  if (!had) await db`UPDATE subscription_plans SET features = array_append(features, 'api_access') WHERE id = ${plan.id}`;
  try {
    const owner = await as(browser, 'owner@iscon.local');
    await owner.goto('/settings/api');
    const name = `E2E POS ${Date.now()}`;
    await owner.getByLabel('Key name').fill(name);
    await owner.getByRole('button', { name: 'Create key' }).click();
    const key = (await owner.locator('code').filter({ hasText: /^isk_[a-z0-9]{8}_[\w-]{20,}$/ }).first().textContent())!.trim();
    const bill = `POS-${Date.now()}`;
    const send = (k: string) => request.post('/api/v1/sales', { headers: { authorization: `Bearer ${k}` }, data: {
      outlet: 'OUT-001', date: today(), bill, items: [{ sku: 'FG-0001', qty: 2 }], payments: { upi: 80 } } });
    const first = await send(key);
    expect(first.status()).toBe(201);
    const again = await send(key);
    expect(again.status()).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
    expect((await send(key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a'))).status()).toBe(401);
    const [n] = await db`SELECT count(*)::int AS c FROM sales_entries WHERE source = 'pos' AND external_ref = ${bill}`;
    expect(n.c).toBe(1);
    await owner.reload();
    const row = owner.getByRole('listitem').filter({ hasText: name });
    await row.getByRole('button', { name: 'Revoke key' }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'Revoke key' }).click();
    await expect(row.getByText('Revoked')).toBeVisible();
    const [k] = await db`SELECT revoked_at FROM api_keys WHERE prefix = ${key.slice(0, 12)}`;
    expect(k.revoked_at).not.toBeNull();
    expect((await send(key)).status()).toBe(401);
  } finally {
    if (!had) await db`UPDATE subscription_plans SET features = array_remove(features, 'api_access') WHERE id = ${plan.id}`;
  }
});

test('Phase 6 pages render for each role', async ({ browser }) => {
  for (const [email, pages] of [
    ['owner@iscon.local', ['/sales', '/sales/new', '/sales/consumption', '/recipes', '/sales/import', '/dashboard']],
    ['cart1@iscon.local', ['/sales', '/sales/new', '/dashboard']],
    ['franchise1@iscon.local', ['/sales', '/dashboard']],
  ] as const) {
    const p = await as(browser, email);
    for (const url of pages) {
      const r = await p.goto(url);
      expect(r?.status(), url).toBeLessThan(400);
      await expect(p.locator('body'), url).not.toContainText(/Application error|Coming in Phase 6/);
    }
    await p.context().close();
  }
});
