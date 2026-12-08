// Phase 9: two-step login. A new (real, non-demo) business's Brand Admin must set up MFA at the next login,
// then needs a code (or a one-time recovery code) every login. Runs against the dev server; DO NOT run in CI
// against production. The business is marked demo afterwards so Super Admin MFA (required once any real
// business exists) does not affect the other specs.
import { expect, test, type Page } from '@playwright/test';
import { allowTestSignup, markTestBusinessesDemo } from './helpers';
import postgres from 'postgres';
import { base32Decode, totp } from '../src/lib/mfa';

process.loadEnvFile('.env.local');
const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
const n = Date.now();
const email = `mfa.${n}@e2e.local`;
const PW = 'Strong-Pass-2026';

test.afterAll(async () => {
  await db`UPDATE tenants SET is_demo = true WHERE id IN (SELECT m.tenant_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email LIKE '%@e2e.local')`;
  await db.end();
});

async function login(page: Page) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PW);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL(/\/mfa/);
}

test.describe.configure({ mode: 'serial' });
let secret = '';
let recovery: string[] = [];

test('Brand Admin of a real business must set up two-step login at the next login', async ({ page }) => {
  await allowTestSignup();
  await page.goto('/register');
  await page.getByLabel('Company name').fill(`MFA Foods ${n}`);
  await page.getByLabel('Brand name').fill('MFA Bhel');
  await page.getByLabel('Your full name').fill('MFA Owner');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill(PW);
  await page.getByLabel('Confirm password').fill(PW);
  await page.getByRole('button', { name: /Start 14-day free trial/ }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  await login(page);
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible();
  // Other pages are not reachable until it is done.
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login|\/mfa/);
  await page.goto('/mfa');

  secret = (await page.getByTestId('mfa-secret').textContent())!.replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await expect(page.getByRole('link', { name: 'Open in authenticator app' })).toHaveAttribute('href', /^otpauth:\/\/totp\//);
  await expect(page.getByTestId('mfa-qr')).toBeVisible();
  expect(await page.getByTestId('mfa-qr').locator('path').getAttribute('d')).toMatch(/^M4 4h1v1h-1z/);

  await page.getByLabel(/6-digit code/).fill('000000');
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByText(/That code is not right/)).toBeVisible();

  await page.getByLabel(/6-digit code/).fill(totp(base32Decode(secret)));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByText('Save these recovery codes now')).toBeVisible();
  recovery = (await page.getByRole('list', { name: 'Recovery codes' }).locator('li').allTextContents()).map((s) => s.trim());
  expect(recovery).toHaveLength(10);
  await page.getByRole('link', { name: 'I saved them, continue' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
});

test('login asks for a code; a recovery code works once', async ({ page }) => {
  await login(page);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await page.getByLabel(/Code from your app/).fill(recovery[0]);
  await page.getByRole('button', { name: 'Verify and log in' }).click();
  await expect(page).toHaveURL(/\/profile\?mfa=recovery-used/);
  await expect(page.getByText(/You have 9 left/)).toBeVisible();

  await login(page);
  await page.getByLabel(/Code from your app/).fill(recovery[0]);
  await page.getByRole('button', { name: 'Verify and log in' }).click();
  await expect(page.getByText(/That code is not right, or it was already used/)).toBeVisible();
});

test('login with the authenticator code; Brand Admin cannot turn it off', async ({ page }) => {
  await login(page);
  // The next 30-second code: allowed by the ±1 step drift and never used before.
  await page.getByLabel(/Code from your app/).fill(totp(base32Decode(secret), Date.now() + 30_000));
  await page.getByRole('button', { name: 'Verify and log in' }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  await page.goto('/profile');
  await expect(page.getByText('Recovery codes left:')).toBeVisible();
  await expect(page.getByText(/must use two-step login, so it cannot be turned off/)).toBeVisible();
  for (const w of [320, 1280]) {
    await page.setViewportSize({ width: w, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test('Super Admin resets two-step login for a locked-out user; overview shows health and errors', async ({ browser }) => {
  await markTestBusinessesDemo(); // the Super Admin needs no MFA while only demo businesses exist
  const sa = await (await browser.newContext()).newPage();
  await sa.goto('/login');
  await sa.getByLabel('Email').fill('admin@platform.local');
  await sa.getByLabel('Password').fill('Demo@12345');
  await sa.getByRole('button', { name: 'Log in' }).click();
  await sa.waitForURL(/\/platform/);

  await expect(sa.getByRole('heading', { name: 'System health' })).toBeVisible();
  await expect(sa.getByText('Database', { exact: true })).toBeVisible();
  await sa.getByText('Server errors (24 h)').click();
  await expect(sa.getByRole('heading', { name: 'Server errors' })).toBeVisible();

  await sa.goto(`/platform/users?q=${encodeURIComponent(email)}`);
  await expect(sa.getByText(/Two-step login on/)).toBeVisible();
  await sa.getByText('Locked out? Reset two-step login').click();
  await expect(sa.getByLabel(/Reason/)).toHaveAttribute('required', ''); // a reason is required (the server checks it too)
  await sa.getByLabel(/Reason/).fill('E2E: owner called from the phone number on file');
  await sa.getByRole('button', { name: 'Reset two-step login' }).click();
  await sa.getByRole('button', { name: 'Yes, reset two-step login' }).click();
  await expect(sa.getByText(/Two-step login is off for this user/)).toBeVisible();
  const [a] = await db`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth.mfa_reset_by_admin'
                       AND entity_id = (SELECT id::text FROM users WHERE email = ${email})`;
  expect(a.n).toBe(1);
  for (const w of [320, 1280]) {
    await sa.setViewportSize({ width: w, height: 800 });
    expect(await sa.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test('pages carry a nonce CSP and same-origin framing headers', async ({ page }) => {
  const res = await page.goto('/login');
  const csp = res!.headers()['content-security-policy'];
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(csp).toContain("frame-ancestors 'self'");
  expect(res!.headers()['x-frame-options']).toBe('SAMEORIGIN');
  expect(res!.headers()['x-request-id']).toBeTruthy();
  // Hydration works under the CSP: the client form shows a field error without a full reload.
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Please correct the highlighted fields.')).toBeVisible();
});
