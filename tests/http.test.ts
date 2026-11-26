import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { loadConfig, makeClock } from '../src/config.ts';
import type { Db } from '../src/db/index.ts';
import { get, scalar } from '../src/db/index.ts';
import { createUser } from '../src/domain/auth.ts';
import { DisabledMetadataAdapter } from '../src/metadata/adapter.ts';
import { buildApp } from '../src/web/app.ts';
import { addBook, addMember, ctxAt, testDb } from './helpers.ts';
import { copyBarcode } from '../src/domain/catalogue.ts';
import { memberBarcode } from '../src/domain/members.ts';

const TODAY = '2026-02-02';
const PW = 'test-password-1';
let app: FastifyInstance;
let db: Db;
let hot: { bookId: number; copyIds: number[] };
let amina: number;

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

async function login(username: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/login',
    headers: FORM,
    payload: form({ username, password: PW }),
  });
  assert.equal(res.statusCode, 302, `login as ${username}`);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  return cookie;
}

before(async () => {
  db = testDb();
  for (const role of ['admin', 'librarian', 'assistant'] as const)
    await createUser(db, TODAY, {
      username: role,
      displayName: `${role} user`,
      role,
      password: PW,
    });
  const ctx = ctxAt(db, TODAY);
  hot = addBook(ctx, 'Hot Title', 2, { authors: 'A. Writer', subjects: 'Fiction', location: 'F1' });
  addBook(ctx, '<script>alert(1)</script> Injection', 1, {
    authors: 'Mallory <b>',
    location: 'F1',
  });
  amina = addMember(ctx, 'Amina Wanjiru', 'student', 'Form 2 East');
  const config = { ...loadConfig({}), todayOverride: TODAY };
  app = await buildApp({
    db,
    config,
    clock: makeClock(TODAY),
    metadata: new DisabledMetadataAdapter(),
  });
});
after(async () => {
  await app.close();
});

describe('access control', () => {
  it('redirects anonymous visitors to the sign-in page', async () => {
    const res = await app.inject({ url: '/catalogue' });
    assert.equal(res.statusCode, 302);
    assert.match(String(res.headers.location), /^\/login\?next=/);
  });

  it('answers htmx requests from a signed-out session with HX-Redirect', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/desk/scan',
      headers: { ...FORM, 'hx-request': 'true' },
      payload: 'code=B000001',
    });
    assert.equal(res.statusCode, 204);
    assert.equal(res.headers['hx-redirect'], '/login');
  });

  it('rejects a wrong password and a locked-out burst of guesses', async () => {
    const bad = (u: string) =>
      app.inject({
        method: 'POST',
        url: '/login',
        headers: FORM,
        payload: form({ username: u, password: 'nope' }),
        remoteAddress: '10.0.0.9',
      });
    assert.equal((await bad('admin')).statusCode, 401);
    for (let i = 0; i < 4; i++) await bad('admin');
    const locked = await bad('admin');
    assert.equal(locked.statusCode, 429);
    assert.match(locked.body, /Too many attempts/);
  });

  it('sets an HttpOnly, SameSite session cookie and never an open redirect', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/login',
      headers: FORM,
      payload: form({ username: 'librarian', password: PW, next: '//evil.example/x' }),
    });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, '/');
    const cookie = String(res.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
  });

  it('keeps assistants out of catalogue editing, reports, settings and audit', async () => {
    const c = await login('assistant');
    for (const url of [
      '/catalogue/new',
      '/reports',
      '/inventory',
      '/settings',
      '/audit',
      '/members/new',
    ]) {
      assert.equal((await app.inject({ url, headers: { cookie: c } })).statusCode, 403, url);
    }
    assert.equal((await app.inject({ url: '/catalogue', headers: { cookie: c } })).statusCode, 200);
    assert.equal((await app.inject({ url: '/desk', headers: { cookie: c } })).statusCode, 200);
  });

  it('keeps librarians out of admin pages but lets them run reports', async () => {
    const c = await login('librarian');
    for (const url of ['/settings', '/settings/users', '/audit'])
      assert.equal((await app.inject({ url, headers: { cookie: c } })).statusCode, 403, url);
    for (const url of [
      '/reports',
      '/reports/overdue',
      '/reports/popular',
      '/reports/activity',
      '/reports/never-borrowed',
      '/reports/term',
      '/reports/overdue/slips',
      '/inventory',
      '/fines',
      '/reservations',
    ]) {
      assert.equal((await app.inject({ url, headers: { cookie: c } })).statusCode, 200, url);
    }
  });

  it('lets admins into every admin page', async () => {
    const c = await login('admin');
    for (const url of [
      '/settings',
      '/settings/types',
      '/settings/calendar',
      '/settings/users',
      '/audit',
    ]) {
      assert.equal((await app.inject({ url, headers: { cookie: c } })).statusCode, 200, url);
    }
  });

  it('blocks forged POSTs from other sites', async () => {
    const c = await login('assistant');
    const res = await app.inject({
      method: 'POST',
      url: '/desk/scan',
      headers: { ...FORM, cookie: c, 'sec-fetch-site': 'cross-site' },
      payload: 'code=DONE',
    });
    assert.equal(res.statusCode, 403);
    const byOrigin = await app.inject({
      method: 'POST',
      url: '/desk/scan',
      headers: { ...FORM, cookie: c, origin: 'https://evil.example', host: 'maktaba.local' },
      payload: 'code=DONE',
    });
    assert.equal(byOrigin.statusCode, 403);
    const ok = await app.inject({
      method: 'POST',
      url: '/desk/scan',
      headers: { ...FORM, cookie: c, 'sec-fetch-site': 'same-origin' },
      payload: 'code=DONE',
    });
    assert.equal(ok.statusCode, 302);
  });

  it('ends the session on sign-out', async () => {
    const c = await login('assistant');
    assert.equal((await app.inject({ url: '/desk', headers: { cookie: c } })).statusCode, 200);
    await app.inject({ method: 'POST', url: '/logout', headers: { cookie: c } });
    assert.equal((await app.inject({ url: '/desk', headers: { cookie: c } })).statusCode, 302);
  });

  it('sends security headers, a strict CSP and no-store on pages', async () => {
    const res = await app.inject({ url: '/login' });
    assert.match(String(res.headers['content-security-policy']), /default-src 'none'/);
    assert.match(String(res.headers['content-security-policy']), /script-src 'self'/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(
      !/<script>[^<]/.test(res.body) && !/ on\w+=/.test(res.body),
      'no inline scripts or handlers',
    );
    assert.ok(!/style="/.test(res.body), 'no inline styles that the CSP would block');
  });

  it('serves htmx and the stylesheet from this origin only', async () => {
    const css = await app.inject({ url: '/css/app.css' });
    assert.equal(css.statusCode, 200);
    const js = await app.inject({ url: '/vendor/htmx.min.js' });
    assert.equal(js.statusCode, 200);
    const page = (await app.inject({ url: '/login' })).body;
    assert.ok(
      !/https?:\/\//.test(page.replace(/xmlns="[^"]+"/g, '')),
      'no external URLs in the page',
    );
  });
});

describe('the desk over HTTP', () => {
  const scan = (c: string, code: string) =>
    app.inject({
      method: 'POST',
      url: '/desk/scan',
      headers: { ...FORM, cookie: c, 'hx-request': 'true' },
      payload: form({ code }),
    });

  it('scan card, scan book -> lent; scan the same book -> returned; scan alone -> not on loan', async () => {
    const c = await login('assistant');
    const card = await scan(c, memberBarcode(amina));
    assert.match(card.body, /Amina Wanjiru/);
    assert.match(card.body, /Scan the books/);
    const barcode = copyBarcode(hot.copyIds[0] as number);
    const lent = await scan(c, barcode);
    assert.match(lent.body, /Lent: Hot Title/);
    assert.match(lent.body, /Due Mon 16 Feb 2026|Due Mon 23 Feb 2026/);
    assert.equal(scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open'"), 1);
    const again = await scan(c, barcode);
    assert.match(again.body, /Returned: Hot Title/);
    assert.equal(scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open'"), 0);
    const done = await scan(c, 'done');
    assert.match(done.body, /Ready for the next member/);
    const alone = await scan(c, copyBarcode(hot.copyIds[1] as number));
    assert.match(alone.body, /Scan a member card first/);
  });

  it('returns a loaned book scanned with no member loaded, and shows a fine for a late one', async () => {
    const c = await login('assistant');
    await scan(c, memberBarcode(amina));
    const barcode = copyBarcode(hot.copyIds[1] as number);
    await scan(c, barcode);
    // make the loan overdue in the past, then scan it with no member loaded
    db.prepare("UPDATE loans SET due_on = '2026-01-12' WHERE status = 'open'").run();
    await scan(c, 'DONE');
    const ret = await scan(c, barcode);
    assert.match(ret.body, /Returned late: Hot Title/);
    assert.match(ret.body, /Fine KES \d+/);
  });

  it('reports unknown cards and labels, ISBNs, and unmatched text clearly', async () => {
    const c = await login('assistant');
    assert.match((await scan(c, 'M99999')).body, /Unknown member card/);
    assert.match((await scan(c, 'B999999')).body, /Unknown book label/);
    assert.match((await scan(c, '9780306406157')).body, /ISBN, not a library label/);
    assert.match((await scan(c, 'Nobody Here')).body, /Nothing found/);
    assert.match((await scan(c, 'Amina')).body, /Amina Wanjiru/);
  });

  it('marks feedback tone for the audible cue and escapes everything', async () => {
    const c = await login('assistant');
    const err = await scan(c, 'B999999');
    assert.match(err.body, /data-tone="error"/);
    assert.match(err.body, /role="alert"/);
  });

  it('keeps one desk per user: scans from another user do not leak the member', async () => {
    const a = await login('assistant');
    const l = await login('librarian');
    await scan(a, memberBarcode(amina));
    const other = await app.inject({ url: '/desk', headers: { cookie: l } });
    assert.match(other.body, /No member loaded/);
    await scan(a, 'DONE');
  });
});

describe('catalogue pages', () => {
  it('escapes titles and authors (no stored XSS)', async () => {
    const c = await login('librarian');
    const res = await app.inject({ url: '/catalogue?q=injection', headers: { cookie: c } });
    assert.ok(!res.body.includes('<script>alert(1)</script>'));
    assert.match(res.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Injection/);
  });

  it('returns only the results fragment for htmx searches, with typo tolerance', async () => {
    const c = await login('librarian');
    const res = await app.inject({
      url: '/catalogue?q=hott',
      headers: { cookie: c, 'hx-request': 'true', 'hx-target': 'results' },
    });
    assert.ok(res.body.startsWith('<div id="results">'));
    assert.match(res.body, /Hot Title/);
    const typo = await app.inject({
      url: '/catalogue?q=hto+tilte',
      headers: { cookie: c, 'hx-request': 'true', 'hx-target': 'results' },
    });
    assert.match(typo.body, /Showing results for/);
  });

  it('validates an ISBN live and rejects a bad one on save', async () => {
    const c = await login('librarian');
    const ok = await app.inject({
      url: '/catalogue/isbn-check?isbn=978-0-306-40615-7',
      headers: { cookie: c },
    });
    assert.match(ok.body, /Valid ISBN-13: 9780306406157/);
    const bad = await app.inject({
      url: '/catalogue/isbn-check?isbn=9780306406158',
      headers: { cookie: c },
    });
    assert.match(bad.body, /check digit/);
    const save = await app.inject({
      method: 'POST',
      url: '/catalogue/new',
      headers: { ...FORM, cookie: c },
      payload: form({ title: 'Bad ISBN Book', isbn: '9780306406158', count: '1' }),
    });
    assert.equal(save.statusCode, 422);
    assert.match(save.body, /check digit/);
    assert.equal(scalar(db, "SELECT COUNT(*) FROM books WHERE title = 'Bad ISBN Book'"), 0);
  });

  it('adds a book with copies and redirects to it', async () => {
    const c = await login('librarian');
    const res = await app.inject({
      method: 'POST',
      url: '/catalogue/new',
      headers: { ...FORM, cookie: c },
      payload: form({
        title: 'Brand New Book',
        authors: 'Zed',
        isbn: '0306406152',
        count: '3',
        location: 'Z1',
        condition: 'new',
        price: '700',
      }),
    });
    assert.equal(res.statusCode, 302);
    const row = get<{ id: number; isbn13: string }>(
      db,
      "SELECT id, isbn13 FROM books WHERE title = 'Brand New Book'",
    );
    assert.equal(row?.isbn13, '9780306406157');
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM copies WHERE book_id = ?', row?.id as number), 3);
    const dup = await app.inject({
      method: 'POST',
      url: '/catalogue/new',
      headers: { ...FORM, cookie: c },
      payload: form({ title: 'Duplicate', isbn: '9780306406157', count: '1' }),
    });
    assert.equal(dup.statusCode, 422);
    assert.match(dup.body, /already in the catalogue/);
  });

  it('shows the optional lookup control only when an adapter is enabled', async () => {
    const c = await login('librarian');
    const res = await app.inject({ url: '/catalogue/new', headers: { cookie: c } });
    assert.match(res.body, /Online lookup is switched off/);
    assert.ok(!res.body.includes('/catalogue/lookup'));
  });

  it('previews a CSV import, then commits it, and downloads the problem report', async () => {
    const c = await login('librarian');
    const csv =
      'title,authors,isbn,copies\nImported One,Ann,,2\n,No Title,,1\nBad Isbn,Bob,12345,1\n';
    const boundary = '----maktabatest';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="books.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`;
    const preview = await app.inject({
      method: 'POST',
      url: '/catalogue/import',
      headers: { cookie: c, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    assert.equal(preview.statusCode, 200);
    assert.match(preview.body, /nothing has been saved yet/i);
    assert.match(preview.body, /Row/);
    assert.equal(scalar(db, "SELECT COUNT(*) FROM books WHERE title = 'Imported One'"), 0);
    const hidden = /name="csv" value="([^"]*)"/.exec(preview.body)?.[1] ?? '';
    const decoded = hidden
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    const errors = await app.inject({
      method: 'POST',
      url: '/catalogue/import',
      headers: { ...FORM, cookie: c },
      payload: form({ csv: decoded, intent: 'errors' }),
    });
    assert.match(String(errors.headers['content-type']), /text\/csv/);
    assert.match(errors.body, /row,field,problem,value/);
    const commit = await app.inject({
      method: 'POST',
      url: '/catalogue/import',
      headers: { ...FORM, cookie: c },
      payload: form({ csv: decoded, intent: 'commit' }),
    });
    assert.match(commit.body, /Import finished/);
    assert.equal(scalar(db, "SELECT COUNT(*) FROM books WHERE title = 'Imported One'"), 1);
    assert.equal(
      scalar(
        db,
        "SELECT COUNT(*) FROM copies c JOIN books b ON b.id = c.book_id WHERE b.title = 'Imported One'",
      ),
      2,
    );
  });

  it('exports CSV and refuses assistants the importer', async () => {
    const c = await login('librarian');
    const out = await app.inject({ url: '/catalogue/export.csv', headers: { cookie: c } });
    assert.match(String(out.headers['content-disposition']), /attachment/);
    assert.match(out.body, /^title,authors,isbn/);
    const a = await login('assistant');
    assert.equal(
      (await app.inject({ url: '/catalogue/import', headers: { cookie: a } })).statusCode,
      403,
    );
  });
});

describe('members, cards and money over HTTP', () => {
  it('prints member cards with inline SVG QR codes and book labels', async () => {
    const c = await login('librarian');
    const cards = await app.inject({ url: '/members/cards', headers: { cookie: c } });
    assert.match(cards.body, /class="id-card"/);
    assert.match(cards.body, /<svg class="qr"/);
    assert.match(cards.body, new RegExp(memberBarcode(amina)));
    const labels = await app.inject({
      url: `/catalogue/labels?book=${hot.bookId}`,
      headers: { cookie: c },
    });
    assert.match(labels.body, /label-tag/);
    assert.match(labels.body, /B00000\d/);
  });

  it('requires a reason to waive and records it', async () => {
    const lib = await login('librarian');
    const ctx = ctxAt(db, TODAY);
    const { copyIds } = addBook(ctx, 'Fine Maker', 1);
    const mid = addMember(ctx, 'Late Larry', 'student', 'Form 1 West');
    const { checkOut } = await import('../src/domain/circulation.ts');
    checkOut(ctxAt(db, '2026-01-12'), mid, copyIds[0] as number);
    const { returnCopy } = await import('../src/domain/circulation.ts');
    returnCopy(ctx, copyIds[0] as number);
    const fine = get<{ id: number; amount_kes: number }>(
      db,
      'SELECT id, amount_kes FROM fines WHERE member_id = ?',
      mid,
    );
    assert.ok(fine && fine.amount_kes > 0);
    const noReason = await app.inject({
      method: 'POST',
      url: `/fines/${fine.id}/waive`,
      headers: { ...FORM, cookie: lib },
      payload: form({ amount: '10', reason: '' }),
    });
    assert.equal(noReason.statusCode, 302);
    assert.equal(scalar(db, 'SELECT waived_kes FROM fines WHERE id = ?', fine.id), 0);
    await app.inject({
      method: 'POST',
      url: `/fines/${fine.id}/waive`,
      headers: { ...FORM, cookie: lib },
      payload: form({ amount: '10', reason: 'Was ill' }),
    });
    assert.equal(scalar(db, 'SELECT waived_kes FROM fines WHERE id = ?', fine.id), 10);
    const asst = await login('assistant');
    const denied = await app.inject({
      method: 'POST',
      url: `/fines/${fine.id}/waive`,
      headers: { ...FORM, cookie: asst },
      payload: form({ amount: '10', reason: 'Because' }),
    });
    assert.equal(denied.statusCode, 403);
    const pay = await app.inject({
      method: 'POST',
      url: `/fines/${fine.id}/pay`,
      headers: { ...FORM, cookie: asst },
      payload: form({ amount: '5' }),
    });
    assert.equal(pay.statusCode, 302);
    assert.equal(scalar(db, 'SELECT paid_kes FROM fines WHERE id = ?', fine.id), 5);
    const audit = await app.inject({
      url: '/audit?action=fine.waive',
      headers: { cookie: await login('admin') },
    });
    assert.match(audit.body, /Was ill/);
  });

  it('lets an admin change fine rules and validates them', async () => {
    const c = await login('admin');
    const bad = await app.inject({
      method: 'POST',
      url: '/settings',
      headers: { ...FORM, cookie: c },
      payload: form({
        school_name: 'X',
        fine_per_day: '-5',
        fine_cap: '0',
        grace_days: '1',
        hold_days: '3',
        never_months: '6',
        block_fines: '0',
        lost_cost: '800',
        weekday: '1',
      }),
    });
    assert.equal(bad.statusCode, 422);
    const ok = await app.inject({
      method: 'POST',
      url: '/settings',
      headers: { ...FORM, cookie: c },
      payload:
        'school_name=Test+School&fine_per_day=20&fine_cap=400&grace_days=2&hold_days=4&never_months=6&block_fines=300&lost_cost=900&block_overdue=1&weekday=1&weekday=2&weekday=3&weekday=4&weekday=5',
    });
    assert.equal(ok.statusCode, 302);
    assert.equal(
      get<{ value: string }>(db, "SELECT value FROM settings WHERE key = 'fine_per_day_kes'")
        ?.value,
      '20',
    );
    const { loadSettings } = await import('../src/domain/settings.ts');
    assert.equal(loadSettings(db).fine.graceDays, 2);
  });

  it('shows how the calendar rolls a due date', async () => {
    const c = await login('admin');
    const res = await app.inject({
      url: '/settings/calendar?date=2026-02-02&days=14',
      headers: { cookie: c },
    });
    assert.match(res.body, /due\s+<strong>Mon 23 Feb 2026<\/strong>/);
    assert.match(res.body, /Half-term/);
  });

  it('returns a friendly 404 for unknown pages and records', async () => {
    const c = await login('librarian');
    assert.equal(
      (await app.inject({ url: '/members/99999', headers: { cookie: c } })).statusCode,
      404,
    );
    assert.equal((await app.inject({ url: '/nope', headers: { cookie: c } })).statusCode, 404);
  });
});
