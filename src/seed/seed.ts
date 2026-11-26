/** Builds a synthetic school library: ~500 titles, 300 students and three terms of circulation. Deterministic. */
import { existsSync, rmSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { openDb, get, run, scalar, all, type Db } from '../db/index.ts';
import { createUser } from '../domain/auth.ts';
import { addCopies, createBook, getCopy, type Condition } from '../domain/catalogue.ts';
import { checkOut, markLost, renewLoan, returnCopy } from '../domain/circulation.ts';
import { RuleError, SYSTEM_ACTOR, type Actor, type Ctx } from '../domain/context.ts';
import { isOpenDay, nextOpenDay } from '../domain/calendar.ts';
import { addDays } from '../domain/dates.ts';
import { isbn13CheckDigit } from '../domain/isbn.ts';
import { collectFine, listMemberFines, waiveFine, balanceOf } from '../domain/ledger.ts';
import { createMember, suspendMember, type MemberType } from '../domain/members.ts';
import { closeSession, scanCopyOnShelf, startSession } from '../domain/inventory.ts';
import { expireHolds, listActiveReservations, reserve } from '../domain/reservations.ts';
import { loadCalendar, setSetting } from '../domain/settings.ts';
import * as D from './data.ts';
import { installSampleCalendar } from './sample-calendar.ts';

export const DEMO_TODAY = '2026-09-22';
export const DEMO_USERS = [
  { username: 'admin', name: 'Achieng Admin', role: 'admin', password: 'maktaba-demo-admin' },
  {
    username: 'librarian',
    name: 'Wanjiku Librarian',
    role: 'librarian',
    password: 'maktaba-demo-librarian',
  },
  {
    username: 'assistant',
    name: 'Brian Assistant',
    role: 'assistant',
    password: 'maktaba-demo-assistant',
  },
] as const;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeedSummary {
  books: number;
  copies: number;
  members: number;
  students: number;
  loans: number;
  openLoans: number;
  overdue: number;
  fines: number;
  reservations: number;
}

interface BookPlan {
  title: string;
  subjects: string;
  location: string;
  copies: number;
  popularity: number;
  price: number;
}

export function seedDatabase(
  db: Db,
  opts: { today?: string; log?: (s: string) => void } = {},
): SeedSummary {
  const today = opts.today ?? DEMO_TODAY;
  const rnd = mulberry32(20260922);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const between = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const ctxFor = (date: string, actor: Actor): Ctx => ({
    db,
    today: date,
    now: `${date}T${String(between(8, 16)).padStart(2, '0')}:${String(between(0, 59)).padStart(2, '0')}:00.000Z`,
    actor,
  });
  const staff: Actor = { id: null, username: 'assistant', role: 'assistant' };
  const librarian: Actor = { id: null, username: 'librarian', role: 'librarian' };

  setSetting(db, 'school_name', 'Sample Secondary School Library');
  setSetting(db, 'sample_data', '1');
  installSampleCalendar(db);
  return runSeed();

  function runSeed(): SeedSummary {
    // ---- Catalogue ------------------------------------------------------------------------------------------
    const plans: BookPlan[] = [];
    const seen = new Set<string>();
    const add = (p: BookPlan) => {
      if (seen.has(p.title)) return false;
      seen.add(p.title);
      plans.push(p);
      return true;
    };
    for (
      let guard = 0;
      plans.filter((p) => p.subjects.startsWith('Fiction')).length < 195 && guard < 5000;
      guard++
    ) {
      const place = pick(D.PLACES);
      const title =
        rnd() < 0.55
          ? `The ${pick(D.FICTION_ADJ)} ${pick(D.FICTION_NOUN)}`
          : `${pick(D.FICTION_ADJ)} ${pick(D.FICTION_NOUN)} of ${place}`;
      add({
        title,
        subjects: `Fiction; ${rnd() < 0.5 ? 'Adventure' : rnd() < 0.5 ? 'Family' : 'Mystery'}`,
        location: `F${between(1, 6)}`,
        copies: between(1, 3),
        popularity: 1 + rnd() * 6,
        price: between(450, 900),
      });
    }
    for (const [subject, topics] of Object.entries(D.SCIENCE)) {
      for (const topic of topics) {
        for (const form of [1, 2, 3, 4]) {
          if (rnd() < 0.8)
            add({
              title: `${subject} for Form ${form}: ${topic}`,
              subjects: `${subject}; Science; Textbook`,
              location: `S${subject[0]}`,
              copies: between(2, 5),
              popularity: 0.6 + rnd() * 2.2,
              price: between(700, 1400),
            });
        }
      }
    }
    for (const topic of D.MATHS)
      for (const form of [1, 2, 3, 4])
        if (rnd() < 0.8)
          add({
            title: `Mathematics Form ${form}: ${topic}`,
            subjects: 'Mathematics; Textbook',
            location: 'M1',
            copies: between(2, 5),
            popularity: 0.5 + rnd() * 1.6,
            price: between(650, 1200),
          });
    for (const p of D.PLACES)
      for (const t of D.HUMANITIES_TEMPLATES)
        if (rnd() < 0.7)
          add({
            title: t.replace('{p}', p),
            subjects: `${rnd() < 0.5 ? 'History' : 'Geography'}; Kenya`,
            location: `H${between(1, 3)}`,
            copies: between(1, 2),
            popularity: 0.3 + rnd() * 2,
            price: between(500, 1100),
          });
    for (const a of D.KISWAHILI_A)
      for (const b of D.KISWAHILI_B)
        if (rnd() < 0.6)
          add({
            title: `${a} ${b}`,
            subjects: 'Kiswahili; Fiction',
            location: 'K1',
            copies: between(1, 3),
            popularity: 0.8 + rnd() * 3,
            price: between(350, 800),
          });
    for (const j of D.BIO_JOBS)
      for (const place of D.PLACES.slice(0, 12))
        if (rnd() < 0.3)
          add({
            title: `The Life of ${pick(D.FIRST_NAMES)} ${pick(D.LAST_NAMES)}, ${j} from ${place}`,
            subjects: 'Biography',
            location: 'B1',
            copies: 1,
            popularity: 0.3 + rnd() * 1.5,
            price: between(500, 1000),
          });
    for (const t of D.PRACTICAL)
      for (const topic of D.PRACTICAL_TOPICS)
        if (rnd() < 0.8)
          add({
            title: t.replace('{t}', topic),
            subjects: t.split(':')[0] as string,
            location: 'R1',
            copies: between(1, 2),
            popularity: 0.2 + rnd() * 1.2,
            price: between(400, 900),
          });

    // A handful that nobody ever reads: realistic, and what the never-borrowed report is for.
    const neglected = new Set(plans.filter(() => rnd() < 0.07).map((p) => p.title));

    const usedIsbn = new Set<string>();
    const bookIds: { bookId: number; plan: BookPlan; copyIds: number[] }[] = [];
    plans.slice(0, 500).forEach((plan, i) => {
      const acquired =
        i % 9 === 0
          ? addDays('2026-08-24', between(0, 20))
          : addDays('2025-03-01', between(0, 430));
      const ctx = ctxFor(acquired, librarian);
      let isbn: string;
      do {
        const base = `978${String(between(100_000_000, 999_999_999))}`;
        isbn = base + isbn13CheckDigit(base);
      } while (usedIsbn.has(isbn));
      usedIsbn.add(isbn);
      const authors = `${pick(D.FIRST_NAMES)} ${pick(D.LAST_NAMES)}`;
      const bookId = createBook(ctx, {
        title: plan.title,
        authors,
        isbn,
        publisher: pick(D.PUBLISHERS),
        year: between(2008, 2025),
        subjects: plan.subjects,
      });
      const copyIds = addCopies(ctx, bookId, {
        count: plan.copies,
        location: plan.location,
        condition: pick<Condition>(['new', 'good', 'good', 'fair']),
        priceKes: plan.price,
      });
      bookIds.push({ bookId, plan, copyIds });
    });

    // ---- People ----------------------------------------------------------------------------------------------
    const usedNames = new Set<string>();
    const person = () => {
      for (;;) {
        const n = `${pick(D.FIRST_NAMES)} ${pick(D.LAST_NAMES)}`;
        if (!usedNames.has(n)) {
          usedNames.add(n);
          return n;
        }
      }
    };
    const memberCtx = ctxFor('2026-01-05', librarian);
    const classes = [
      'Form 1 East',
      'Form 1 West',
      'Form 2 East',
      'Form 2 West',
      'Form 3 East',
      'Form 3 West',
      'Form 4 East',
      'Form 4 West',
    ];
    const people: { id: number; type: MemberType; weight: number }[] = [];
    let adm = 0;
    for (let i = 0; i < 300; i++) {
      const cls = classes[i % classes.length] as string;
      const id = createMember(memberCtx, {
        name: person(),
        type: 'student',
        className: cls,
        memberNo: `S26-${String(++adm).padStart(4, '0')}`,
      });
      // Reading appetite: a quarter barely read, a few read a lot.
      const r = rnd();
      people.push({
        id,
        type: 'student',
        weight: r < 0.25 ? 0.05 : r < 0.8 ? 1 : r < 0.95 ? 3 : 8,
      });
    }
    for (let i = 0; i < 14; i++)
      people.push({
        id: createMember(memberCtx, {
          name: `${pick(['Mr', 'Mrs', 'Ms'])} ${pick(D.LAST_NAMES)}`,
          type: 'teacher',
          className: '',
          memberNo: `T-${String(i + 1).padStart(3, '0')}`,
        }),
        type: 'teacher',
        weight: 1.5,
      });
    for (let i = 0; i < 8; i++)
      people.push({
        id: createMember(memberCtx, {
          name: person(),
          type: 'community',
          className: '',
          memberNo: `C-${String(i + 1).padStart(3, '0')}`,
        }),
        type: 'community',
        weight: 0.8,
      });

    // ---- Circulation, day by day ------------------------------------------------------------------------------------
    const cal = loadCalendar(db);
    const popular = bookIds.filter((b) => !neglected.has(b.plan.title));
    const popTotal = popular.reduce((a, b) => a + b.plan.popularity, 0);
    const peopleTotal = people.reduce((a, p) => a + p.weight, 0);
    const weighted = <T>(items: T[], total: number, w: (t: T) => number): T => {
      let x = rnd() * total;
      for (const it of items) {
        x -= w(it);
        if (x <= 0) return it;
      }
      return items[items.length - 1] as T;
    };
    const plannedReturn = new Map<number, string>(); // loan id -> date
    const plannedRenew = new Map<number, string>();
    let day = '2026-01-05';
    while (day <= today) {
      if (isOpenDay(cal, day)) {
        const sys: Ctx = { ...ctxFor(day, SYSTEM_ACTOR) };
        expireHolds(sys);

        // Returns scheduled for today (or earlier, if the planned day was a closure).
        for (const [loanId, due] of [...plannedReturn.entries()]) {
          if (due > day) continue;
          const loan = get<{ copy_id: number; member_id: number; status: string }>(
            db,
            'SELECT copy_id, member_id, status FROM loans WHERE id = ?',
            loanId,
          );
          plannedReturn.delete(loanId);
          if (!loan || loan.status !== 'open') continue;
          const ctx = ctxFor(day, staff);
          if (rnd() < 0.005) {
            try {
              markLost(ctxFor(day, librarian), loanId);
              continue;
            } catch {
              /* fall through to a normal return */
            }
          }
          returnCopy(ctx, loan.copy_id);
          const fines = listMemberFines(db, loan.member_id).filter(
            (f) => f.created_on === day && balanceOf(f) > 0,
          );
          for (const f of fines) {
            const r = rnd();
            if (r < 0.62) collectFine(ctx, f.id, balanceOf(f));
            else if (r < 0.74)
              waiveFine(
                ctxFor(day, librarian),
                f.id,
                balanceOf(f),
                pick([
                  'Family bereavement',
                  'Was sick during exams',
                  'Book was held back by the teacher',
                  'First offence, head teacher agreed',
                ]),
              );
          }
        }
        // Renewals.
        for (const [loanId, when] of [...plannedRenew.entries()]) {
          if (when > day) continue;
          plannedRenew.delete(loanId);
          try {
            const r = renewLoan(ctxFor(day, staff), loanId);
            const due = r.dueOn;
            plannedReturn.set(
              loanId,
              due > day && rnd() < 0.85
                ? addDays(due, -between(0, 4))
                : addDays(due, between(1, 12)),
            );
          } catch (e) {
            if (!(e instanceof RuleError)) throw e;
          }
        }
        // Collecting ready holds.
        for (const r of listActiveReservations(db).filter((x) => x.status === 'ready')) {
          if (rnd() < 0.55 && r.copy_id) {
            try {
              const out = checkOut(ctxFor(day, staff), r.member_id, r.copy_id);
              plannedReturn.set(out.loanId, addDays(out.dueOn, -between(0, 5)));
            } catch (e) {
              if (!(e instanceof RuleError)) throw e;
            }
          }
        }
        // New loans.
        const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
        const term = cal.terms.find((t) => day >= t.start && day <= t.end);
        const rush = term && day <= addDays(term.start, 20) ? 1.4 : 1;
        const n = Math.round((weekday === 5 ? 9 : 14 + between(0, 9)) * rush);
        for (let k = 0; k < n; k++) {
          const who = weighted(people, peopleTotal, (p) => p.weight);
          const book = weighted(popular, popTotal, (b) => b.plan.popularity);
          const free = book.copyIds.find((cid) => getCopy(db, cid)?.status === 'available');
          const ctx = ctxFor(day, staff);
          if (free === undefined) {
            if (rnd() < 0.3) {
              try {
                reserve(ctx, book.bookId, who.id);
              } catch (e) {
                if (!(e instanceof RuleError)) throw e;
              }
            }
            continue;
          }
          try {
            const out = checkOut(ctx, who.id, free);
            const r = rnd();
            const due = out.dueOn;
            const planned =
              r < 0.66
                ? addDays(due, -between(0, 9))
                : r < 0.86
                  ? addDays(due, between(1, 4))
                  : r < 0.96
                    ? addDays(due, between(5, 20))
                    : addDays(due, between(25, 80));
            plannedReturn.set(
              out.loanId,
              nextOpenDay(cal, planned < addDays(day, 1) ? addDays(day, 1) : planned) ?? planned,
            );
            if (rnd() < 0.09)
              plannedRenew.set(out.loanId, nextOpenDay(cal, addDays(day, between(5, 10))) ?? due);
          } catch (e) {
            if (!(e instanceof RuleError)) throw e;
          }
        }
      }
      day = addDays(day, 1);
    }

    // Leave a few titles with a hold waiting on the shelf, so the hold flow is visible from the first minute.
    let queued = 0;
    for (const b of popular) {
      if (queued >= 4) break;
      const copies = b.copyIds
        .map((cid) => getCopy(db, cid))
        .filter((c) => c && c.status !== 'lost');
      if (copies.length === 0 || !copies.every((c) => c?.status === 'on_loan')) continue;
      const waiting = people
        .filter((p) => p.type === 'student')
        .slice(queued * 7 + 3, queued * 7 + 5);
      try {
        for (const w of waiting) reserve(ctxFor(addDays(today, -2), staff), b.bookId, w.id);
        const loan = get<{ copy_id: number }>(
          db,
          "SELECT l.copy_id FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.book_id = ? AND l.status = 'open' LIMIT 1",
          b.bookId,
        );
        if (loan) returnCopy(ctxFor(addDays(today, -1), staff), loan.copy_id);
        queued++;
      } catch (e) {
        if (!(e instanceof RuleError)) throw e;
      }
    }

    // A few members the librarian has suspended, and one shelf check with two copies missing.
    const bad = people.filter((p) => p.type === 'student' && p.weight > 1).slice(0, 2);
    for (const p of bad)
      suspendMember(
        ctxFor(today, librarian),
        p.id,
        'Two books not returned after repeated reminders',
      );
    const f1 = ctxFor(addDays(today, -6), librarian);
    const sid = startSession(f1, 'F1');
    const onShelf = all<{ barcode: string }>(
      db,
      "SELECT barcode FROM copies WHERE location = 'F1' AND status = 'available' ORDER BY id",
    );
    onShelf
      .slice(0, Math.max(0, onShelf.length - 2))
      .forEach((c) => scanCopyOnShelf(f1, sid, c.barcode));
    closeSession(f1, sid);

    return {
      books: scalar(db, 'SELECT COUNT(*) FROM books'),
      copies: scalar(db, 'SELECT COUNT(*) FROM copies'),
      members: scalar(db, 'SELECT COUNT(*) FROM members'),
      students: scalar(db, "SELECT COUNT(*) FROM members WHERE type = 'student'"),
      loans: scalar(db, 'SELECT COUNT(*) FROM loans'),
      openLoans: scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open'"),
      overdue: scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open' AND due_on < ?", today),
      fines: scalar(db, 'SELECT COUNT(*) FROM fines'),
      reservations: scalar(db, 'SELECT COUNT(*) FROM reservations'),
    };
  }
}

export async function addDemoUsers(db: Db, today: string): Promise<void> {
  for (const u of DEMO_USERS)
    await createUser(db, today, {
      username: u.username,
      displayName: u.name,
      role: u.role,
      password: u.password,
    });
}

// ---- CLI ------------------------------------------------------------------------------------------------------
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { values } = parseArgs({
    options: { db: { type: 'string' }, force: { type: 'boolean' }, today: { type: 'string' } },
  });
  const config = loadConfig();
  const path = values.db ?? config.dbPath;
  if (path !== ':memory:' && existsSync(path)) {
    const probe = openDb(path);
    const marker = get<{ value: string }>(
      probe,
      "SELECT value FROM settings WHERE key = 'sample_data'",
    );
    const hasData = scalar(probe, 'SELECT COUNT(*) FROM members') > 0;
    probe.close();
    if (hasData && !marker && !values.force) {
      console.error(
        `Refusing to overwrite ${path}: it contains data that is not sample data. Use --db <other path>, or --force to wipe it.`,
      );
      process.exit(1);
    }
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
  }
  const db = openDb(path);
  const today = values.today ?? DEMO_TODAY;
  const t0 = Date.now();
  const s = seedDatabase(db, { today });
  await addDemoUsers(db, today);
  run(db, 'ANALYZE');
  console.log(
    `Seeded ${path} in ${((Date.now() - t0) / 1000).toFixed(1)}s (synthetic data, as of ${today}):`,
  );
  console.log(
    `  ${s.books} titles, ${s.copies} copies, ${s.members} members (${s.students} students)`,
  );
  console.log(
    `  ${s.loans} loans (${s.openLoans} out now, ${s.overdue} overdue), ${s.fines} fines, ${s.reservations} reservations`,
  );
  console.log('Sign in with admin / librarian / assistant. Demo passwords are in the README.');
  console.log(
    `Tip: MAKTABA_TODAY=${today} npm start   (so the app behaves as if today were ${today})`,
  );
}
