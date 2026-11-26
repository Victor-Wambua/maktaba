import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.fill('#username', 'librarian');
  await page.fill('#password', 'maktaba-demo-librarian');
  await page.click('button[type=submit]');
});

test('search updates as you type and forgives typos', async ({ page }) => {
  await page.goto('/catalogue');
  await page.locator('#q').pressSequentially('phisics', { delay: 20 });
  await expect(page.locator('#results')).toContainText('Showing results for');
  await expect(page.locator('#results')).toContainText('Physics Made Simple');
  await expect(page).toHaveURL(/q=phisics/);
});

test('the add-book form checks ISBN digits as you type', async ({ page }) => {
  await page.goto('/catalogue/new');
  await page.fill('#f-isbn', '9780306406158');
  await expect(page.locator('#isbn-msg')).toContainText('check digit does not match');
  await page.fill('#f-isbn', '978-0-306-40615-7');
  await expect(page.locator('#isbn-msg')).toContainText('Valid ISBN-13: 9780306406157');
});

test('member cards print as a sheet of QR codes', async ({ page }) => {
  await page.goto('/members/cards');
  await expect(page.locator('.id-card')).toHaveCount(2);
  await expect(page.locator('.id-card svg.qr').first()).toBeVisible();
});
