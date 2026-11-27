/**
 * The demo's own additions to the app's pages: a banner with the controls (simulated date, role, reset) and, on the
 * desk, a scanner simulator. They are plain HTML added to the real pages on the way out; the app's code is untouched.
 */
import { get, type Db } from '../../src/db/index.ts';
import { formatDate, formatShort } from '../../src/domain/dates.ts';
import { esc } from './rewrite.ts';
import {
  DATE_JUMPS,
  DATE_MAX,
  DATE_MIN,
  DEMO_USERS,
  REPO_URL,
  SAMPLE_BOOKS,
  SAMPLE_CARDS,
} from './samples.ts';

export interface ChromeCtx {
  /** URL prefix of the app, for example /maktaba/app */
  base: string;
  /** URL prefix of the demo's own files, for example /maktaba/demo */
  assets: string;
  /** URL of the landing page, for example /maktaba/ */
  site: string;
  date: string;
  username: string | null;
  /** The app path being shown, so a control can send the visitor back to it. */
  path: string;
}

export function headTags(c: ChromeCtx): string {
  return (
    `<meta name="demo-base" content="${esc(c.base)}">` +
    `<link rel="stylesheet" href="${esc(c.assets)}/bar.css">` +
    `<script src="${esc(c.assets)}/bar.js" defer></script>`
  );
}

function hidden(c: ChromeCtx): string {
  return `<input type="hidden" name="next" value="${esc(c.path)}">`;
}

export function demoBar(c: ChromeCtx): string {
  const jumps = DATE_JUMPS.map(
    (j) =>
      `<option value="${j.date}"${j.date === c.date ? ' selected' : ''}>${esc(j.label)}</option>`,
  ).join('');
  const roles = DEMO_USERS.map(
    (u) =>
      `<option value="${u.username}"${u.username === c.username ? ' selected' : ''}>${esc(u.label)}</option>`,
  ).join('');
  const act = (name: string) => `${esc(c.base)}/__demo/${name}`;
  return `<div class="demo-bar no-print" role="region" aria-label="About this demo">
  <div class="demo-bar-inner">
    <p class="demo-msg"><strong>Static demo.</strong> Runs in your browser on invented data; nothing is sent anywhere. The real project is a Fastify and SQLite web server: <a href="${REPO_URL}">repository and README</a>. <a href="${esc(c.site)}">How this demo works</a>.</p>
    <details class="demo-ctl">
      <summary>Demo controls <span class="demo-date">Date: ${esc(formatShort(c.date))}</span></summary>
      <div class="demo-ctl-grid">
        <form method="post" action="${act('date')}" class="demo-form">
          ${hidden(c)}
          <p class="demo-form-title" id="demo-date-h">Simulated date</p>
          <p class="demo-hint">Today is ${esc(formatDate(c.date))}. Due dates and fines use this date and the school calendar. The date cannot go before 22 Sep 2026, where the sample data ends.</p>
          <div class="demo-row">
            <label for="demo-date">Date</label>
            <input id="demo-date" name="date" type="date" value="${c.date}" min="${DATE_MIN}" max="${DATE_MAX}" required>
            <button class="btn secondary sm" type="submit">Set date</button>
          </div>
          <div class="demo-row">
            <label for="demo-jump">Jump to</label>
            <select id="demo-jump" name="jump">${jumps}</select>
            <button class="btn secondary sm" type="submit" name="use" value="jump">Go to date</button>
          </div>
          <div class="demo-row demo-steps" role="group" aria-labelledby="demo-date-h">
            <button class="btn secondary sm" type="submit" name="step" value="-1">Back 1 day</button>
            <button class="btn secondary sm" type="submit" name="step" value="1">Forward 1 day</button>
            <button class="btn secondary sm" type="submit" name="step" value="7">Forward 1 week</button>
          </div>
        </form>
        <form method="post" action="${act('role')}" class="demo-form">
          <p class="demo-form-title">Who is signed in</p>
          <p class="demo-hint">A shortcut for the demo: it skips the password. The sign-in page still works with the passwords on the landing page.</p>
          <div class="demo-row">
            <label for="demo-role">Role</label>
            <select id="demo-role" name="role">${roles}</select>
            <button class="btn secondary sm" type="submit">Switch role</button>
          </div>
        </form>
        <form method="post" action="${act('reset')}" class="demo-form">
          <p class="demo-form-title">Start again</p>
          <p class="demo-hint">Your changes are saved in this browser only. Reset restores the sample library and the date.</p>
          <button class="btn danger sm" type="submit">Reset demo data</button>
        </form>
      </div>
    </details>
  </div>
</div>`;
}

interface CodeLine {
  code: string;
  text: string;
}

function describeCard(db: Db, code: string): CodeLine {
  const m = get<{ id: number; name: string; type: string; status: string }>(
    db,
    'SELECT id, name, type, status FROM members WHERE barcode = ?',
    code,
  );
  if (!m) return { code, text: 'not a known card' };
  const out = get<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM loans WHERE member_id = ? AND status = 'open'",
    m.id,
  )?.n;
  const extra = m.status === 'suspended' ? 'suspended' : `${out ?? 0} out`;
  return { code, text: `${m.name}, ${m.type}, ${extra}` };
}

function describeBook(db: Db, code: string): CodeLine {
  const b = get<{ id: number; title: string; status: string }>(
    db,
    'SELECT c.id, b.title, c.status FROM copies c JOIN books b ON b.id = c.book_id WHERE c.barcode = ?',
    code,
  );
  if (!b) return { code, text: 'not in the catalogue' };
  let where = 'on the shelf';
  if (b.status === 'on_loan') {
    const l = get<{ name: string; due_on: string }>(
      db,
      "SELECT m.name, l.due_on FROM loans l JOIN members m ON m.id = l.member_id WHERE l.copy_id = ? AND l.status = 'open'",
      b.id,
    );
    where = l ? `out to ${l.name}, due ${formatShort(l.due_on)}` : 'out';
  } else if (b.status === 'on_hold') where = 'on the hold shelf';
  else if (b.status !== 'available') where = b.status.replace('_', ' ');
  return { code, text: `${b.title}, ${where}` };
}

const codeButton = (l: CodeLine) =>
  `<li><button type="button" class="demo-code" data-scan="${esc(l.code)}"><span class="mono">${esc(l.code)}</span><span>${esc(l.text)}</span></button></li>`;

export function deskSimulator(db: Db): string {
  const cards = SAMPLE_CARDS.map((c) => describeCard(db, c));
  const books = SAMPLE_BOOKS.map((c) => describeBook(db, c));
  return `<details class="demo-sim no-print" open>
  <summary><h2 id="demo-sim-h">Scanner simulator</h2></summary>
  <p class="demo-hint">A USB scanner types a code and presses Enter. These buttons do the same in the scan box above, at scanner speed. Tab to a code and press Enter. The descriptions show the current data.</p>
  <div class="demo-sim-grid">
    <div>
      <h3>Member cards</h3>
      <ul class="demo-codes">${cards.map(codeButton).join('')}</ul>
    </div>
    <div>
      <h3>Book labels</h3>
      <ul class="demo-codes">${books.map(codeButton).join('')}</ul>
    </div>
  </div>
  <div class="demo-sim-actions">
    <button type="button" class="btn secondary sm" data-scan-seq="M00005,B000005,B000007">Play: lend two books</button>
    <button type="button" class="btn secondary sm" data-scan-seq="B000810">Play: return an overdue book</button>
    <form class="demo-send" data-scan-form>
      <label for="demo-code">Send any code as a scan</label>
      <input id="demo-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="M00005">
      <button class="btn secondary sm" type="submit">Send</button>
    </form>
  </div>
</details>`;
}
