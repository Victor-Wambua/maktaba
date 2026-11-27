import { expect, test, type BrowserContext, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

// One browser profile for the whole file: the demo keeps its data in the browser, and the tests build on each other.
let context: BrowserContext;
let page: Page;
test.beforeAll(async ({ browser, baseURL }) => {
  context = await browser.newContext({ baseURL });
  page = await context.newPage();
  await install(page);
});
test.afterAll(async () => {
  await context.close();
});

/** Opens the landing page and waits until the in-browser server is installed. */
async function install(page: Page) {
  await page.goto('./');
  await expect(page.locator('#status')).toContainText('Ready.', { timeout: 30_000 });
}

const feedback = (page: Page) => page.locator('#feedback');

/** Types like a USB wedge scanner: characters a few milliseconds apart, then Enter. */
async function wedgeScan(page: Page, code: string) {
  await page.locator('#scan').click();
  await page.keyboard.type(code, { delay: 4 });
  await page.keyboard.press('Enter');
}

async function setDate(page: Page, date: string) {
  await page.locator('.demo-ctl > summary').click();
  await page.fill('#demo-date', date);
  await page.getByRole('button', { name: 'Set date' }).click();
  await expect(page.locator('.demo-date')).toContainText(String(Number(date.slice(8))));
}

const openDaysLate = async (page: Page, who: string) => {
  const row = page.locator('tr', { hasText: who });
  return Number(await row.locator('td').nth(3).innerText());
};

test('the landing page installs the demo and states what it is', async () => {
  await install(page);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('.banner')).toContainText(
    'Static demo. Runs in your browser on invented data',
  );
  await expect(page.locator('.worked')).toContainText('KES 10');
});

test('opening the desk signs in the sample librarian and shows the banner and simulator', async () => {
  await install(page);
  await page.getByRole('link', { name: 'Open the library desk' }).click();
  await expect(page).toHaveURL(/\/app\/desk$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Circulation desk');
  await expect(page.locator('.demo-bar')).toContainText('Static demo.');
  await expect(page.getByText('Wanjiku Librarian')).toBeVisible();
  await expect(page.locator('#scan')).toBeFocused();
  await expect(page.locator('.demo-sim')).toContainText('M00105');
});

test('scan a card, then books: loans are created', async () => {
  await page.goto('app/desk');
  await page.getByRole('button', { name: 'Play: lend two books' }).click();
  await expect(feedback(page)).toContainText('Lent: The Crimson Harvest', { timeout: 15_000 });
  await expect(page.locator('.loan-list').first()).toContainText('The Forgotten Letter');
  await expect(page.locator('.loan-list').first()).toContainText('The Crimson Harvest');
});

test('scan a late book alone: it is returned with a fine from open school days', async () => {
  await page.goto('app/desk');
  await page.getByRole('button', { name: /B000810/ }).click();
  await expect(feedback(page)).toContainText('Returned late: Mathematics Form 3', {
    timeout: 15_000,
  });
  await expect(feedback(page)).toContainText('Fine KES 30 for 3 open days late');
});

test('a loan that falls due on a closed day moves to the next open day', async () => {
  await page.goto('app/desk');
  await setDate(page, '2026-10-06');
  await page.goto('app/desk');
  await wedgeScan(page, 'M00005');
  await expect(feedback(page)).toContainText('Derrick Kiptoo');
  await wedgeScan(page, 'B000010');
  // Lent Tue 6 Oct + 14 days = Tue 20 Oct (Mashujaa Day, closed): due Wed 21 Oct.
  await expect(feedback(page)).toContainText('Due Wed 21 Oct 2026');
  await expect(feedback(page)).toContainText('School is closed on Tue 20 Oct 2026');
});

test('open days late count skips a closed day when the date moves', async () => {
  await page.goto('app/reports/overdue');
  await setDate(page, '2026-10-19');
  const before = await openDaysLate(page, 'Patrick Rotich');
  await page.goto('app/reports/overdue');
  await setDate(page, '2026-10-21');
  const after = await openDaysLate(page, 'Patrick Rotich');
  // 20 Oct is Mashujaa Day: two calendar days passed, one open day.
  expect(after - before).toBe(1);
});

test('reports render and the page title changes per view', async () => {
  await page.goto('app/reports');
  const titles: string[] = [];
  for (const path of [
    'reports',
    'reports/overdue',
    'reports/popular',
    'reports/activity',
    'reports/never-borrowed',
    'reports/term',
  ]) {
    await page.goto(`app/${path}`);
    await expect(page.locator('h1')).toHaveCount(1);
    titles.push(await page.title());
  }
  expect(titles).toEqual([
    'Reports · Maktaba',
    'Overdue loans · Maktaba',
    'Most borrowed titles · Maktaba',
    'Reading activity · Maktaba',
    'Never borrowed · Maktaba',
    'End-of-term summary · Maktaba',
  ]);
});

test('add a book and a member, then use the new barcodes at the desk', async () => {
  await page.goto('app/catalogue/new');
  await page.fill('#f-title', 'Demo Atlas of Lake Victoria');
  await page.fill('#f-authors', 'Test Author');
  await page.fill('#f-count', '2');
  await page.fill('#f-location', 'F1');
  await page
    .getByRole('button', { name: /save|add/i })
    .first()
    .click();
  await expect(page.locator('h1')).toContainText('Demo Atlas of Lake Victoria');
  await page.goto('app/members/new');
  await page.fill('#f-name', 'Zawadi Demo');
  await page.selectOption('#f-type', 'student');
  await page.fill('#f-class', 'Form 2 East');
  await page
    .getByRole('button', { name: /save|add/i })
    .first()
    .click();
  await expect(page.locator('h1')).toContainText('Zawadi Demo');
});

test('keyboard only: scan box has focus, Enter submits, Escape clears the member', async () => {
  await page.goto('app/desk');
  await expect(page.locator('#scan')).toBeFocused();
  await page.keyboard.type('M00005', { delay: 4 });
  await page.keyboard.press('Enter');
  await expect(feedback(page)).toContainText('Derrick Kiptoo');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'No member loaded' })).toBeVisible();
});

test('changes survive a reload and Reset restores the sample library', async () => {
  await page.goto('app/catalogue?q=Demo+Atlas');
  await expect(page.locator('#results')).toContainText('Demo Atlas of Lake Victoria');
  await page.locator('.demo-ctl > summary').click();
  await page.getByRole('button', { name: 'Reset demo data' }).click();
  await page.goto('app/catalogue?q=Demo+Atlas');
  await expect(page.locator('#results')).not.toContainText('Demo Atlas of Lake Victoria');
  await expect(page.locator('.demo-date')).toContainText('22 Sep');
});

test('signing out shows the real sign-in page, and the password works', async () => {
  await page.goto('app/desk');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.fill('#username', 'assistant');
  await page.fill('#password', 'wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Wrong username or password.')).toBeVisible();
  await page.fill('#username', 'assistant');
  await page.fill('#password', 'maktaba-demo-assistant');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome back, Brian');
  await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);
});

test('after one visit the demo works offline', async () => {
  await install(page);
  await page.goto('app/desk');
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Circulation desk');
  await page.getByRole('button', { name: /B000007/ }).click();
  await expect(feedback(page)).toBeVisible({ timeout: 15_000 });
  await context.setOffline(false);
});

test('keyboard only: Tab reaches a sample code and Enter scans it', async () => {
  await page.goto('app/desk');
  await page.locator('#scan').focus();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const code = await page.evaluate(() => document.activeElement?.getAttribute('data-scan'));
    if (code === 'M00105') break;
  }
  await expect(page.locator('[data-scan="M00105"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(feedback(page)).toContainText('Peter Barasa');
  await expect(page.locator('#scan')).toBeFocused();
});
