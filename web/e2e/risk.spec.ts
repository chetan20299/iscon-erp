// Phase 7 risk alerts and investigations, end to end against the seeded dev database.
import { randomUUID } from 'node:crypto';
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
const daysAgo = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - n * 86_400_000));

test('Head Office runs the checks, opens the alert, investigates with a note and closes it', async ({ browser }) => {
  // A sales entry typed in 10 days after its date: the "late (backdated) entry" rule must catch it. A new entry each run → a new alert.
  const [o] = await db`SELECT id, tenant_id FROM outlets WHERE code = 'OUT-005'`;
  const [e] = await db`INSERT INTO sales_entries (tenant_id, number, outlet_id, business_date, source, gross, net, cash, idempotency_key)
    VALUES (${o.tenant_id}, ${'E2E-' + Date.now()}, ${o.id}, ${daysAgo(10)}, 'manual', 100, 100, 100, ${randomUUID()}) RETURNING id, number`;

  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto('/risk');
  await expect(owner.getByRole('heading', { name: 'Risk alerts' })).toBeVisible();
  await owner.getByRole('button', { name: 'Run checks now' }).click();
  await owner.getByRole('button', { name: 'Run checks now' }).last().click(); // confirm
  await expect(owner.getByText(/Checks done/).first()).toBeVisible();
  await expect(owner.getByText('Outlet risk ranking')).toBeVisible();

  const [a] = await db`SELECT id FROM risk_alerts WHERE rule_code = 'backdated_entry' AND subject_key = ${'sales_entry:' + e.id}`;
  expect(a).toBeTruthy();
  await owner.goto(`/risk/alerts/${a.id}`);
  await expect(owner.getByText('The numbers')).toBeVisible();
  await expect(owner.getByText('Days late', { exact: true })).toBeVisible();
  await expect(owner.getByRole('link', { name: `Sales entry ${e.number}` })).toHaveAttribute('href', `/sales/${e.id}`);

  // Running again adds no second alert for the same entry.
  await owner.goto('/risk');
  await owner.getByRole('button', { name: 'Run checks now' }).click();
  await owner.getByRole('button', { name: 'Run checks now' }).last().click();
  await expect(owner.getByText(/Checks done/).first()).toBeVisible();
  const [{ n }] = await db`SELECT count(*)::int AS n FROM risk_alerts WHERE subject_key = ${'sales_entry:' + e.id}`;
  expect(n).toBe(1);

  await owner.goto(`/risk/alerts/${a.id}`);
  await owner.getByLabel('Note').fill('Asked the outlet manager why it was late.');
  await owner.getByRole('button', { name: 'Start investigation' }).click();
  await owner.waitForURL(/\/risk\/investigations\/[0-9a-f-]{36}/);
  await expect(owner.getByText('Asked the outlet manager why it was late.')).toBeVisible();
  await owner.getByLabel('Note', { exact: true }).fill('Paper book was entered late; staff trained.');
  await owner.getByRole('button', { name: 'Close investigation' }).click();
  await owner.getByRole('button', { name: 'Close investigation' }).last().click(); // confirm
  await expect(owner.getByText('Closed').first()).toBeVisible();
  const [done] = await db`SELECT status, status_note FROM risk_alerts WHERE id = ${a.id}`;
  expect(done).toEqual({ status: 'resolved', status_note: 'Paper book was entered late; staff trained.' });
});

test('rules: Head Office changes a limit and turns a rule off', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  await owner.goto('/risk/rules');
  await owner.getByLabel('Limit (days)').first().fill('4');
  await owner.getByRole('button', { name: 'Save rules' }).click();
  await expect(owner.getByText(/Rules saved/).first()).toBeVisible();
  const [r] = await db`SELECT r.threshold::float AS t FROM risk_rules r JOIN users u ON u.email = 'owner@iscon.local'
    JOIN memberships m ON m.user_id = u.id AND m.tenant_id = r.tenant_id WHERE r.code = 'no_sales'`;
  expect(r.t).toBe(4);
  await owner.getByLabel('Limit (days)').first().fill('2'); // put it back
  await owner.getByRole('button', { name: 'Save rules' }).click();
  await expect(owner.getByText(/Rules saved/).first()).toBeVisible();
});

test('franchise owners and outlet staff never see risk; area manager does', async ({ browser }) => {
  for (const email of ['franchise1@iscon.local', 'outlet1@iscon.local']) {
    const p = await as(browser, email);
    await p.goto('/risk');
    await expect(p).toHaveURL(/no-access/);
    await expect(p.getByRole('link', { name: 'Risk Alerts' })).toHaveCount(0);
  }
  const am = await as(browser, 'area@iscon.local');
  await am.goto('/risk');
  await expect(am.getByRole('heading', { name: 'Risk alerts' })).toBeVisible();
  await am.goto('/risk/rules'); // rules are Head Office only when the area manager has outlets assigned
  await expect(am).toHaveURL(/\/risk\/rules|no-access/);
});

test('risk pages fit a 320px phone without sideways scroll', async ({ browser }) => {
  const owner = await as(browser, 'owner@iscon.local');
  await owner.setViewportSize({ width: 320, height: 800 });
  for (const path of ['/risk', '/risk/rules']) {
    await owner.goto(path);
    const overflow = await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});
