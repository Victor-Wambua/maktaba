# Maktaba

**A lightweight library system for schools, churches and community libraries that still run on paper registers.**
Scan a card, scan a book, done. Due dates and fines follow the school calendar, so a term holiday is never counted as "late".

[![CI](https://github.com/Victor-Wambua/maktaba/actions/workflows/ci.yml/badge.svg)](https://github.com/Victor-Wambua/maktaba/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node 22 | 24](https://img.shields.io/badge/node-22%20%7C%2024-339933)
![SQLite FTS5](https://img.shields.io/badge/SQLite-FTS5-003b57)

**Live demo: <https://victor-wambua.github.io/maktaba/>** (runs in your browser on invented data, nothing is sent anywhere)

![The circulation desk after scanning a late return](docs/screenshots/desk-late-return.png)

> **Status:** portfolio build. It runs locally with synthetic sample data. It has **not** been used in a real library and
> has **not** been tried with a physical barcode scanner; the scan flow is tested with simulated keystrokes (see [Testing](#testing)).
> _Maktaba_ is Swahili for "library".

## Live demo

The [demo](https://victor-wambua.github.io/maktaba/) is the real application running in your browser, with no server behind it (approach: real code, not a re-implementation).
A service worker answers the page's requests with this repository's own routes, templates and domain code (`src/`, unmodified); the database is SQLite compiled to WebAssembly (FTS5 included),
loaded with the output of the repository's seed code. A small in-page router stands in for Fastify, and `node:crypto` and `node:sqlite` have browser stand-ins in `demo/src/shims/`.
`tests` compare those stand-ins with the Node originals (search, reports, fines, scrypt, SHA-256).

Simulated: the server and network, the clock (you choose today's date), the scanner (buttons type codes into the scan box at scanner speed), and cookies (kept in the demo's own store).
Not exercised: the cross-site request check and login throttling (every request is marked same-origin), several desks at once. Your changes stay in this browser; **Reset demo data** restores the sample library.
Build and test it with `npm run demo:test` (build into `demo/dist`, then Playwright); `npm run demo:build` and `npm run demo:serve` to look at it at <http://127.0.0.1:8981/maktaba/>.

![The demo's overdue list, after moving the date past Mashujaa Day](docs/screenshots/demo-overdue-after-holiday.png)

## The problem

In many school, church and community libraries the loan register is a notebook. Books go missing because nobody can see who has what.
Nobody knows what is overdue, or which titles are actually read. Fines get argued about, and "days overdue" is meaningless when the book
went home over a three-week holiday. The librarian is often a volunteer with fifteen minutes a day and an old PC.

## What it does

- **Circulation desk.** One keyboard-first screen built for USB barcode scanners (they type like a keyboard).
  Scan a member card, then books: loans are created. Scan a book on its own: it is returned. Green, amber and red feedback with an optional sound.
  Renewals, a hold queue with expiry, lost-book handling (replacement cost, write-off) and waivers that need a reason.
- **School calendar.** Terms and closures (half-term, public holidays) are configurable. A loan that would fall due on a closed day moves to the next open day.
  **Fines accrue only on open school days**, with a per-day amount, a cap and grace days, all in whole KES.
- **Catalogue.** Books with physical copies (each has an accession number, a barcode, a condition and a shelf location).
  ISBN-10/13 check-digit validation, search over title/author/subject/ISBN with SQLite FTS5 ranking and a typo-tolerant fallback,
  CSV import (preview first, row-level error report) and export.
  An _optional_ Open Library lookup exists but is **off by default** and is never called in tests.
- **Members.** Students, teachers and community members with class/form, borrowing limits by type and suspension.
  Printable member cards and book labels with QR codes drawn server-side as inline SVG.
- **Reports.** Overdue list with printable reminder slips per class, most-borrowed titles, reading activity per class and term (inline SVG charts),
  never-borrowed titles (weeding candidates), shelf check (scan a shelf, see what is missing) and a one-page end-of-term summary.
- **Roles and audit.** Librarian, assistant and admin. Every loan, return, renewal, fine, payment and waiver is written to an audit log.
- **Built for cheap hardware.** Server-rendered pages, no build step for the front end, htmx vendored locally, no CDN, dark mode, print stylesheets,
  works from 360 px wide.

|                                                                           |                                                                      |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| ![Search with typo tolerance](docs/screenshots/catalogue-typo-search.png) | ![Reading activity per class](docs/screenshots/reading-activity.png) |
| Typo-tolerant search ("phisics" finds Physics)                            | Reading activity per class and month                                 |
| ![Member cards](docs/screenshots/member-cards.png)                        | ![Dark mode desk](docs/screenshots/desk-dark-lend.png)               |
| Printable member cards with QR codes                                      | The desk in dark mode, lending two books                             |

The desk also works on a phone: ![Desk on a phone](docs/screenshots/desk-mobile.png)

## Quick start

Needs Node 22.18 or newer (22, 24 and 26 are tested). No other services: the database is a single SQLite file.

```bash
git clone https://github.com/Victor-Wambua/maktaba.git
cd maktaba
npm ci
npm run seed                      # 500 synthetic books, 300 students, three terms of loans
MAKTABA_TODAY=2026-09-22 npm start
```

Open <http://127.0.0.1:4260> and sign in with one of the **demo-only** accounts:

| Username    | Password                 | Role                                             |
| ----------- | ------------------------ | ------------------------------------------------ |
| `admin`     | `maktaba-demo-admin`     | everything, including settings and the audit log |
| `librarian` | `maktaba-demo-librarian` | catalogue, members, fines, reports, shelf check  |
| `assistant` | `maktaba-demo-assistant` | the circulation desk and read-only lookups       |

`MAKTABA_TODAY` is a demo clock. The sample data ends on 22 Sep 2026, mid Term 3, so setting it makes "today" match the data
(overdue loans, a hold waiting on the shelf). Without it the app uses the real date in Nairobi, which with this sample calendar is a school holiday.
`npm run demo` does the seed and the start in one go.

Try the desk: open **Desk**, type `M00005` and Enter (a member card), then `B000005` and `B000007` (books). Scan `B000005` again to return it.
Type `M00105`, Enter, then `B000810`, Enter to see a late return with a fine.

**For a real library** skip the seed, create the first admin, and enter your term dates under Admin, School calendar:

```bash
npm run user:add -- --username wanjiku --name "Wanjiku Kamau" --role admin --password '<a long password>'
npm start
```

`npm run seed` refuses to overwrite a database that holds non-sample data.

## How it works

```mermaid
flowchart LR
  Scanner["USB scanner<br/>(keyboard wedge)"] -->|"types code + Enter"| Input["#scan input<br/>(htmx form)"]
  Input -->|"POST /desk/scan"| Fastify
  subgraph Server["Fastify + server-rendered pages"]
    Fastify --> Desk["desk.ts<br/>what does this code mean?"]
    Desk --> Circ["circulation.ts<br/>rules + state machine"]
    Circ --> Cal["calendar.ts + fines.ts<br/>open days, due dates, fines"]
    Circ --> Res["reservations.ts<br/>hold queue"]
    Circ --> DB[("SQLite<br/>node:sqlite, FTS5")]
    Circ --> Audit["audit_log"]
  end
  Fastify -->|"HTML fragment + feedback tone"| Input
```

- **Domain first.** `src/domain/` holds the rules and knows nothing about HTTP. Routes in `src/web/routes/` call it and render HTML.
- **One transaction per action.** A loan, a return with its fine, and the audit row commit together or not at all. A partial unique index guarantees at most one open loan per copy.
- **Time is modelled, not guessed.** Dates are plain `YYYY-MM-DD` strings, an "open day" is defined once, and due dates and fines are both built on it.
- **Scanner-shaped UI.** The desk is a single text box. Codes are told apart by prefix (`M…` card, `B…` book label). The box is cleared the instant a scan is sent, never loses focus, and scans are queued so a fast burst is processed in order.
- **Strict by default.** CSP with no inline script or style, no external requests, hashed session tokens, scrypt passwords, login throttling, Sec-Fetch-Site CSRF guard, parameterised SQL, escaped output.

The reasoning behind the main decisions is in the [case study](docs/CASE-STUDY.md).

## Testing

```bash
npm test            # unit + HTTP tests (node:test)
npm run test:e2e    # Playwright, needs: npx playwright install chromium
npm run check       # typecheck + lint + unit tests
```

Measured on my machine, passing on Node 22.23, 24.22 and 26.0:

- **242 unit and HTTP tests** in about 2 seconds. Table-driven checks of the calendar and fine engine (holiday roll-forward, weekends, grace, cap, term boundaries, no terms configured, calendar gaps),
  ISBN validation, the circulation state machine (double loans, limits, suspension, blocks, renewals, reservation queue and expiry, lost and found, waivers and write-offs, audit trail, rollback),
  FTS ranking and typo fallback, CSV parsing and import errors, role permissions, authentication, QR structure, and the whole site over HTTP with `fastify.inject` (access control, CSRF, security headers, XSS escaping, import, cards).
- **10 browser tests** (Playwright, Chromium) of the desk and catalogue. The scanner is simulated with `page.keyboard.type(code, { delay: 4 })` followed by Enter, including a back-to-back burst of five scans with no waiting.
- The seed has its own tests (500 titles, valid ISBNs, no loans on closed days, deterministic output).

CI runs lint, typecheck, tests and a build-and-boot on Node 22 and 24, plus the browser tests on both.
No test calls a third-party service; the Open Library adapter is tested with an injected fake `fetch` and a saved response fixture.

## Project layout

```
src/
  domain/      rules: calendar, fines, circulation, reservations, ledger, search, csv, reports, auth
  db/          node:sqlite helpers and the schema
  metadata/    optional ISBN lookup (off by default) + test double
  web/         Fastify app, templates (plain functions), SVG charts, routes/
  seed/        deterministic synthetic library
public/        css, desk.js, vendored htmx 2.0.11 (0BSD)
tests/         unit + HTTP tests        e2e/  Playwright specs and a throwaway server
docs/          CASE-STUDY.md, screenshots
demo/          the static demo: landing page, service worker build, browser stand-ins, tests
```

## Configuration

| Variable                 | Default           | Meaning                                                                               |
| ------------------------ | ----------------- | ------------------------------------------------------------------------------------- |
| `PORT`                   | `4260`            | HTTP port                                                                             |
| `HOST`                   | `127.0.0.1`       | Bind address. Use `0.0.0.0` for other PCs on the school network (put it behind HTTPS) |
| `MAKTABA_DB`             | `data/maktaba.db` | SQLite file                                                                           |
| `MAKTABA_SECURE_COOKIES` | `0`               | Set `1` behind HTTPS                                                                  |
| `MAKTABA_METADATA`       | `off`             | `openlibrary` enables the optional ISBN lookup button                                 |
| `MAKTABA_TODAY`          | empty             | Demo clock, `YYYY-MM-DD`                                                              |

Fine rules, borrowing limits, hold days and the calendar are edited in the app under Admin. See `.env.example`.

## Design notes (demo)

The demo adds a banner with the date, role and reset controls, and on the desk a scanner simulator whose sample codes are described from the current data. It folds away after a scan so the result stays in view,
and starts closed on phones. Controls have visible labels and targets of at least 40 px, the simulator works with Tab and Enter, and light, dark and reduced-motion settings are followed. The landing page's worked fine example is computed
by `computeOverdueFine` at build time, not typed in.

## Status and roadmap

Working today: everything listed above, against synthetic data.

Known limitations: no RFID, one library only (no branches), English-only interface, no email or SMS reminders (slips are printed),
no member CSV import yet, and the Open Library adapter was checked once by hand against the live response shape but is not exercised by any automated test.
Sessions and the desk's current member are in memory/SQLite on one server process; there is no clustering.

Next steps I would take: import members from the school's existing class lists, a Swahili interface, SMS reminders to parents through a gateway,
nightly SQLite backups to a USB stick, and trying the desk with a real scanner and a real volunteer.

## Author

Built by Victor Wambua — [portfolio](https://victor-wambua.github.io/victor-portfolio/) · [case studies](https://github.com/Victor-Wambua/case-studies)

Released under the [MIT License](LICENSE).
