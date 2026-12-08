// Hindi and Gujarati: switch on My Account, menu + dashboard change, no sideways scroll at 320px and 1280px.
// Resets the user to English afterwards (other specs log in with English labels).
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

const USER = 'owner@iscon.local';
const PAGES = ['/dashboard', '/stock', '/orders', '/sales/new'];
const LANGS = [
  { code: 'hi', home: 'होम', stock: 'स्टॉक', heading: /नमस्ते|डैशबोर्ड/ },
  { code: 'gu', home: 'હોમ', stock: 'સ્ટોક', heading: /નમસ્તે|ડેશબોર્ડ/ },
] as const;

async function setLanguageInDb(lang: string) {
  process.loadEnvFile('.env.local');
  const db = postgres(process.env.DATABASE_URL_OWNER!, { max: 1, onnotice: () => {} });
  await db`UPDATE users SET preferred_language = ${lang} WHERE email = ${USER}`;
  await db.end();
}

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel(/Email|ईमेल|ઇમેઇલ/).fill(USER);
  await page.getByLabel(/^(Password|पासवर्ड|પાસવર્ડ)/).fill('Demo@12345');
  await page.getByRole('button', { name: /^(Log in|लॉग इन|લોગ ઇન)$/ }).click();
  await page.waitForURL(/dashboard/);
}

async function noOverflow(page: Page, label: string) {
  const { scroll, inner, root } = await page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('[data-scroll-root]');
    return { scroll: document.documentElement.scrollWidth, inner: window.innerWidth, root: r ? r.scrollWidth - r.clientWidth : 0 };
  });
  expect.soft(scroll, `${label}: page is ${scroll}px wide in a ${inner}px window`).toBeLessThanOrEqual(inner);
  expect.soft(root, `${label}: main area scrolls sideways by ${root}px`).toBeLessThanOrEqual(0);
}

test.describe.configure({ mode: 'serial' });
test.afterAll(() => setLanguageInDb('en'));

test('login page language buttons set the cookie language', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'हिन्दी' }).click();
  await expect(page.getByRole('heading', { name: 'लॉग इन' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
});

for (const l of LANGS) {
  test(`switch to ${l.code} on My Account`, async ({ page }) => {
    await setLanguageInDb('en');
    await page.setViewportSize({ width: 1280, height: 900 });
    await login(page);
    await page.goto('/profile');
    await page.getByLabel('Language').selectOption(l.code);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', l.code);

    await page.goto('/dashboard');
    const menu = page.getByRole('navigation').first();
    await expect(menu.getByRole('link', { name: l.home })).toBeVisible();
    await expect(menu.getByRole('link', { name: l.stock })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(l.heading);

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of PAGES) {
        await page.goto(path);
        await noOverflow(page, `${l.code} ${path} @${width}`);
      }
    }
  });
}
