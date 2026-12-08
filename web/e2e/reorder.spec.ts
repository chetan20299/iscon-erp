// Outlet reorder levels and reorder suggestions (migration 0019).
import { expect, test, type Page } from '@playwright/test';

async function login(page: Page, email = 'owner@iscon.local') {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Demo@12345');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test('head office sets an outlet reorder level; low stock lists the outlet and suggests an order', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await login(page);
  await page.goto('/outlets');
  await page.locator('[data-row] a').first().click();
  await page.getByRole('link', { name: /Reorder levels/ }).click();
  await expect(page.getByRole('heading', { name: 'Reorder levels' })).toBeVisible();
  const levelsUrl = page.url();
  const row = page.getByTestId('reorder-row').first();
  const name = (await row.locator('p').first().innerText()).trim();
  await row.getByLabel(/Reorder at/).fill('999999');
  await page.getByRole('button', { name: 'Save reorder levels' }).click();
  await expect(page.getByText(/Saved 1 item|Nothing changed/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto('/stock?tab=low');
  await expect(page.getByText(name).first()).toBeVisible();
  const suggest = page.getByRole('link', { name: 'Suggest outlet order' }).first();
  await expect(suggest).toBeVisible();
  await suggest.click();
  await expect(page.getByText('Suggested from low stock')).toBeVisible();
  await expect(page.getByText(name).first()).toBeVisible(); // pre-filled in the cart, not sent

  // Clean up: clear the level again (saved as 0).
  await page.goto(levelsUrl);
  await page.getByTestId('reorder-row').first().getByLabel(/Reorder at/).fill('');
  await page.getByRole('button', { name: 'Save reorder levels' }).click();
  await expect(page.getByText(/Saved 1 item/)).toBeVisible();
});

test('a warehouse below its reorder level pre-fills a purchase request (not sent)', async ({ page }) => {
  await login(page);
  await page.goto('/stock?tab=low');
  const suggest = page.getByRole('link', { name: 'Suggest purchase request' }).first();
  test.skip(!(await suggest.isVisible()), 'no warehouse is below its reorder level in the seed');
  await suggest.click();
  await expect(page).toHaveURL(/\/purchases\/requests\/new\?suggest=/);
  await expect(page.getByText('Suggested from low stock')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send for approval' })).toBeVisible();
});

test('outlet staff cannot open the reorder levels screen', async ({ page }) => {
  await login(page, 'cart1@iscon.local');
  await page.goto('/outlets/00000000-0000-4000-8000-000000000001/reorder');
  await expect(page).toHaveURL(/no-access|login/);
});
