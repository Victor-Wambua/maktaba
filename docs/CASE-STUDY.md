# Case study: Maktaba, a library desk for volunteers on old PCs

## The problem

In a school, church or community library, someone volunteers for fifteen minutes a day. The loan register is a notebook, and the PC (if there is one) is ten years old. Four things go wrong:

1. Books go missing, because "who has it?" means flipping through pages.
2. Nobody knows what is overdue, so reminders never happen.
3. Fines get argued about. "I was away." "It was the holidays." "You never told me."
4. Nobody knows which titles are read and which gather dust, so the next purchase is a guess.

The third one is the interesting one. A paper register has no idea that school was closed for three weeks. Any system that counts calendar days will bill a child for the April holiday.

## Goals and non-goals

**Goals.** A desk a volunteer can learn in one sitting. Fines a head teacher would call fair. A record of every change. Fast on cheap hardware. Printable slips, cards and labels, because paper is still the interface.

**Non-goals.** RFID, multiple branches, a public online catalogue, e-books, payments. I also did not try it with a physical scanner: everything below about scanners rests on how keyboard-wedge scanners are documented to behave, plus simulated keystrokes.

## What I built

Maktaba is a Fastify and TypeScript app with server-rendered pages, htmx for the few interactive parts, and one SQLite file. Its heart is a circulation desk: one text box that understands member cards, book labels and typed names.

![The desk](screenshots/desk-late-return.png)

Around it: a catalogue with copies and typo-tolerant search, members with QR cards, holds, fines with waivers and an audit trail, reports, and a shelf check. A seed script builds a synthetic school (500 titles, 300 students, three terms of loans).

## Design decisions and trade-offs

### 1. Model time once, and build everything on it

A day is **open** when it is inside a term, on a school weekday, and not in a closure. That one function (`isOpenDay`) drives two things:

- **Due dates.** A loan is N calendar days, and if that lands on a closed day it rolls forward to the next open day. A 14-day loan taken on Mon 2 Feb 2026 would be due on Mon 16 Feb, which is half-term, so it is due Mon 23 Feb.
- **Fines.** The fine counts open days strictly after the due date, up to and including the return date. Then grace days come off, the per-day amount applies, and a cap limits the total. A book due on Fri 29 Jul and returned on the first day of the next term is three open days late, not twenty-six.

I considered a nightly job that increments "days overdue". I rejected it: a job that is down for a week produces wrong money, and you cannot ask it what the fine would have been on the 14th. Computing from the dates at the moment of return is stateless and testable, and costs a loop over a few hundred days.

Two edge cases took thought. If the calendar has terms but none after the due date, there is no "next open day", so Maktaba keeps the nominal date and tells the librarian to add the next term rather than inventing one. If no terms are configured at all, it treats Monday to Friday as open so a new install works on day one. Dates are `YYYY-MM-DD` strings and all arithmetic is in UTC, so daylight saving and time zones cannot move a due date. The only clock read is "today in Nairobi", which is UTC+3.

About 60 table-driven cases cover roll-forward over half-term, Good Friday into the April holiday, Madaraka Day, grace, cap, no cap, term boundaries and a six-day school week.

### 2. The scanner is a keyboard

A USB scanner in keyboard-wedge mode types the code and presses Enter. So the "scanner integration" is a text box with good manners:

- **One box, many meanings.** Codes have prefixes: `M00042` is a member card, `B000123` a book label. A book that is out gets returned; a book on the shelf gets lent to the loaded member. Typed text is searched as a member number or name, so a lost card does not stop the queue. A bare ISBN gets a gentle hint to scan the library label, not the back cover.
- **Focus never leaves.** The box autofocuses, refocuses after each response, and takes focus back if a click lands on empty space. Esc means "next member".
- **Clear on send.** The value is emptied the moment the request is built, so the next scan can start straight away.
- **Order matters.** Requests go through htmx's `queue all` sync, and the current member lives on the server per user, not in a hidden field. Otherwise a fast "card, book, book" could be sent with the old member.

The browser test that types five scans back to back found a real bug. After each response I called `select()` on the input to highlight leftover text. When the next code was already half-typed, the next character replaced the selection, and `M00002` arrived as `2`. The fix was to never select. That is exactly the sort of bug that only shows up with a real wedge, which is why the burst test exists. It is still a simulation.

Feedback is large, coloured and also audible (a short chime, a double beep, a low buzz). If the server cannot be reached the page says plainly that the scan was **not** recorded.

### 3. Server-rendered pages, not a single-page app

The users are volunteers on old machines with slow networks. Plain HTML is fast there, works in whatever browser is installed, and fails simply: there is no client state to get out of sync. Templates are ordinary TypeScript functions with an escaping tag, htmx is vendored (52 KB, no CDN), and the Content Security Policy forbids inline script and style. The desk falls back to normal form posts if JavaScript is off.

The alternative was a React single-page app: nicer transitions, but a build pipeline, a bundle to ship and a second place to validate input.

### 4. SQLite with FTS5, using `node:sqlite`

One file, no server, easy to back up by copying. I used the `node:sqlite` module that ships with Node rather than `better-sqlite3`, so there is no native build to fail on a school PC. Its bundled SQLite has FTS5; I confirmed that by running the full suite on Node 22, 24 and 26.

Search ranks with BM25 weighted towards title and ISBN. For typos, FTS5 cannot do fuzzy matching, so when a query finds nothing I read the terms from an `fts5vocab` table, find those within one or two edits (Damerau-Levenshtein) and re-run the match with the near neighbours. "phisics" finds Physics, and the page says what it corrected to.

### 5. Hold queue with one invariant

A reservation queue can be a pile of special cases. I kept one rule: **a title has queued reservations only if it has no copy on the shelf.** Every event that could free a copy (a return, a new copy, a cancelled or expired hold) calls one function that moves free copies onto the hold shelf for the first people in line. Holds expire after a number of _open_ days, using the same calendar. Because the rule is an invariant, checkout never has to ask "is someone waiting?".

### 6. Money is integers, and every change is explained

Fines are whole shillings everywhere. A waiver needs a written reason and goes to the audit log with who did it; only admins can write off a lost book. Permissions are checked in the route and again in the domain function, so a missing route guard cannot leak a waiver.

## How it is kept correct and safe

- **Tests.** 242 unit and HTTP tests run in about two seconds, plus 10 Playwright tests. They cover the rules, not just the happy path: you cannot lend a copy that is out, limits hold per member type, a failed checkout leaves no audit rows, import errors name the row and field, and an assistant gets a 403 where a librarian does not. CI runs on Node 22 and 24.
- **Database guarantees.** A partial unique index allows only one open loan per copy, so even a bug cannot double-lend. Foreign keys are on, and each action is one transaction.
- **Security.** Passwords use scrypt. Session tokens are random and stored hashed. Logins are throttled. State-changing requests are checked with `Sec-Fetch-Site` (and `Origin` as a fallback). All SQL is parameterised, output is escaped and the CSP is strict. CSV export neutralises spreadsheet formulas.
- **Privacy.** Member data stays in the local database. The ISBN lookup is off by default and, when on, sends only the ISBN.
- **Honesty about data.** All sample data is synthetic; the ISBNs have valid check digits but belong to no real book.

## What I would do differently, and what is next

I would write the desk's burst test before the desk, not after. I would also model members without a class (teachers, visitors) properly from the start; in the overdue report they are still a special group.

Next: import members from existing class lists, a Swahili interface, SMS reminders to parents via a gateway, scheduled backups, and a session with a real scanner and a real volunteer. That last one is the test that matters, and I have not done it.

## Status

Portfolio build. It runs locally with synthetic data. Not used in a real library and not tried with a physical scanner. The Open Library adapter is real code, was checked once by hand against the live API's response shape, and is covered by tests only through an injected fake.
