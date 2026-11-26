import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

/** Types like a USB wedge scanner: characters arrive a few milliseconds apart, ended by Enter. */
async function wedgeScan(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 4 });
  await page.keyboard.press('Enter');
}

const feedback = (page: Page) => page.locator('#feedback');

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.fill('#username', 'assistant');
  await page.fill('#password', 'maktaba-demo-assistant');
  await page.click('button[type=submit]');
  await page.goto('/desk');
});

test('the scan box has focus the moment the desk opens', async ({ page }) => {
  await expect(page.locator('#scan')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'No member loaded' })).toBeVisible();
});

test('scan a card, scan books: loans are created and the due date skips half-term', async ({
  page,
}) => {
  await wedgeScan(page, 'M00001');
  await expect(feedback(page)).toContainText('Amina Wanjiru');
  await expect(feedback(page)).toHaveClass(/info/);

  await wedgeScan(page, 'B000001');
  await expect(feedback(page)).toContainText('Lent: Safari Tales');
  await expect(feedback(page)).toHaveClass(/success/);
  // Lent Mon 2 Feb + 14 days = Mon 16 Feb, which is half-term: it moves to Mon 23 Feb.
  await expect(feedback(page)).toContainText('Due Mon 23 Feb 2026');
  await expect(feedback(page)).toContainText('School is closed on Mon 16 Feb 2026');
  await expect(page.locator('#scan')).toBeFocused();
  await expect(page.locator('#scan')).toHaveValue('');

  await wedgeScan(page, 'B000004');
  await expect(feedback(page)).toContainText('Lent: River Songs');
  await expect(page.locator('.loan-list').first().locator('li')).toHaveCount(2);
});

test('scanning a book that is out returns it, with or without a member loaded', async ({
  page,
}) => {
  // The previous test left Amina holding B000001 and B000004 (the desk remembers the member).
  await expect(page.getByRole('heading', { name: 'Amina Wanjiru' })).toBeVisible();
  await wedgeScan(page, 'B000004');
  await expect(feedback(page)).toContainText('Returned: River Songs');
  await expect(feedback(page)).toHaveClass(/success/);

  await page.keyboard.press('Escape');
  await expect(feedback(page)).toContainText('Ready for the next member');
  await expect(page.getByRole('heading', { name: 'No member loaded' })).toBeVisible();

  await wedgeScan(page, 'B000001'); // alone: this is a return
  await expect(feedback(page)).toContainText('Returned: Safari Tales');
});

test('a late return shows a fine counted in open school days only', async ({ page }) => {
  await wedgeScan(page, 'B000005');
  await expect(feedback(page)).toContainText('Returned late: The Late Reader');
  await expect(feedback(page)).toHaveClass(/warn/);
  // Due Mon 26 Jan, back Mon 2 Feb: 5 open days late, 1 grace day, 4 x KES 10.
  await expect(feedback(page)).toContainText('Fine KES 40 for 4 open days late');
});

test('errors are loud and stop the loan: unknown label, no member, limit reached', async ({
  page,
}) => {
  await wedgeScan(page, 'B999999');
  await expect(feedback(page)).toHaveClass(/error/);
  await expect(feedback(page)).toContainText('Unknown book label');

  await wedgeScan(page, 'B000006'); // no member loaded and the book is on the shelf
  await expect(feedback(page)).toContainText('Scan a member card first');

  await wedgeScan(page, 'M00002');
  await expect(feedback(page)).toContainText('Brian Otieno');
  await expect(feedback(page)).toContainText('owes KES 40');
});

test('a fast burst of scans is processed in order against the right member', async ({ page }) => {
  await wedgeScan(page, 'DONE');
  await expect(feedback(page)).toContainText('Ready for the next member');
  // No waiting between scans: card, three books, then a fourth that must hit the student limit.
  for (const code of ['M00001', 'B000001', 'B000002', 'B000003', 'B000006'])
    await wedgeScan(page, code);
  await expect(feedback(page)).toContainText('already has 3 of 3 books');
  await expect(feedback(page)).toHaveClass(/error/);
  await expect(page.locator('.loan-list').first().locator('li')).toHaveCount(3);
  await expect(page.locator('#scan')).toBeFocused();
});

test('a typed name finds the member when the card is missing', async ({ page }) => {
  await wedgeScan(page, 'DONE');
  await page.keyboard.type('Brian');
  await page.keyboard.press('Enter');
  await expect(feedback(page)).toContainText('Brian Otieno');
});
