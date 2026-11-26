import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkOut, markLost, renewLoan, returnCopy } from '../src/domain/circulation.ts';
import { collectFine, listMemberFines, waiveFine } from '../src/domain/ledger.ts';
import {
  closeSession,
  markCopyMissing,
  scanCopyOnShelf,
  shelfReport,
  startSession,
} from '../src/domain/inventory.ts';
import {
  activityByClass,
  currentTerm,
  listTerms,
  loansByMonth,
  neverBorrowed,
  overdueByClass,
  popularTitles,
  termSummary,
} from '../src/domain/reports.ts';
import { PermissionError } from '../src/domain/permissions.ts';
import { getCopy } from '../src/domain/catalogue.ts';
import { addBook, addMember, ctxAt, testDb } from './helpers.ts';

function scenario() {
  const db = testDb();
  const c0 = ctxAt(db, '2025-06-01');
  const old = addBook(c0, 'Old Neglected Atlas', 1, { location: 'Z9' });
  const ctx = ctxAt(db, '2026-01-12');
  const hot = addBook(ctx, 'Hot Title', 3);
  const calm = addBook(ctx, 'Calm Title', 1);
  const ann = addMember(ctx, 'Ann', 'student', 'Form 1 East');
  const bob = addMember(ctx, 'Bob', 'student', 'Form 1 East');
  const cat = addMember(ctx, 'Cat', 'student', 'Form 2 West');
  checkOut(ctx, ann, hot.copyIds[0] as number); // due 26 Jan
  checkOut(ctx, bob, hot.copyIds[1] as number);
  checkOut(ctx, cat, hot.copyIds[2] as number);
  checkOut(ctx, ann, calm.copyIds[0] as number);
  return { db, ctx, old, hot, calm, ann, bob, cat };
}

describe('reports', () => {
  it('groups overdue loans by class with accrued fines on open days only', () => {
    const { db } = scenario();
    const groups = overdueByClass(db, '2026-01-30');
    assert.deepEqual(
      groups.map((g) => g.className),
      ['Form 1 East', 'Form 2 West'],
    );
    const f1 = groups[0];
    assert.equal(f1?.loans.length, 3);
    // due Mon 26 Jan; back Fri 30 Jan = 4 open days late, grace 1 => 3 chargeable x 10 = 30 each
    assert.equal(f1?.loans[0]?.accruedKes, 30);
    assert.equal(f1?.accruedKes, 90);
    assert.equal(overdueByClass(db, '2026-01-26').length, 0, 'not overdue on the due date');
  });

  it('ranks the most borrowed titles within a date range', () => {
    const { db } = scenario();
    const top = popularTitles(db, '2026-01-01', '2026-03-31', 5);
    assert.equal(top[0]?.title, 'Hot Title');
    assert.equal(top[0]?.loans, 3);
    assert.equal(top[0]?.borrowers, 3);
    assert.equal(popularTitles(db, '2025-01-01', '2025-12-31').length, 0);
  });

  it('summarises reading activity per class and per month', () => {
    const { db } = scenario();
    const act = activityByClass(db, '2026-01-01', '2026-03-31');
    const f1 = act.find((a) => a.className === 'Form 1 East');
    assert.equal(f1?.members, 2);
    assert.equal(f1?.loans, 3);
    assert.equal(f1?.readers, 2);
    assert.equal(f1?.perMember, 1.5);
    assert.deepEqual(loansByMonth(db, '2026-01-01', '2026-03-31'), [
      { month: '2026-01', loans: 4 },
    ]);
  });

  it('lists never-borrowed titles that have been on the shelf long enough', () => {
    const { db } = scenario();
    const list = neverBorrowed(db, '2026-01-30', 6);
    assert.deepEqual(
      list.map((b) => b.title),
      ['Old Neglected Atlas'],
    );
    assert.equal(neverBorrowed(db, '2026-01-30', 36).length, 0);
  });

  it('builds an end-of-term summary from loans, fines and the audit log', () => {
    const { db, ctx, hot, bob } = scenario();
    const late = ctxAt(db, '2026-02-03');
    returnCopy(late, hot.copyIds[0] as number); // Ann returns Hot Title: due 26 Jan, 6 open days late -> 50
    const renew = renewLoan(ctxAt(db, '2026-01-20'), 2);
    assert.equal(renew.renewals, 1);
    const lostLoan = markLost(ctx, 3);
    assert.ok(lostLoan.replacementKes > 0);
    const [fine] = listMemberFines(db, 1);
    collectFine(late, fine?.id as number, 20);
    waiveFine(late, fine?.id as number, 30, 'Ill during exams');
    const term = listTerms(db)[0];
    assert.equal(term?.name, 'Term 1 2026');
    const s = termSummary(db, term as NonNullable<typeof term>, '2026-04-03');
    assert.equal(s.loans, 4);
    assert.equal(s.returns, 1);
    assert.equal(s.renewals, 1);
    assert.equal(s.lost, 1);
    assert.equal(s.finesCollectedKes, 20);
    assert.equal(s.finesWaivedKes, 30);
    assert.equal(s.stillOut, 2);
    assert.equal(s.overdueAtEnd, 2);
    assert.equal(s.topTitles[0]?.title, 'Hot Title');
    assert.equal(s.newCopies, 4);
    assert.ok(bob > 0);
    assert.equal(currentTerm(db, '2026-02-01')?.name, 'Term 1 2026');
    assert.equal(currentTerm(db, '2026-05-02')?.name, 'Term 2 2026');
    assert.equal(
      currentTerm(db, '2026-04-10')?.name,
      'Term 1 2026',
      'in the holidays: the term that just ended',
    );
  });
});

describe('shelf check (inventory)', () => {
  it('finds missing copies and flags discrepancies', () => {
    const { db, ctx, hot, calm, old } = scenario();
    const sessionId = startSession(ctx, 'A1');
    // A1 holds: Hot x3 (all on loan), Calm x1 (on loan). Return two so they are expected on the shelf.
    returnCopy(ctx, hot.copyIds[0] as number);
    returnCopy(ctx, hot.copyIds[1] as number);
    returnCopy(ctx, calm.copyIds[0] as number);
    const barcode = (id: number) => getCopy(db, id)?.barcode as string;
    assert.equal(scanCopyOnShelf(ctx, sessionId, barcode(hot.copyIds[0] as number)).kind, 'ok');
    assert.equal(scanCopyOnShelf(ctx, sessionId, barcode(hot.copyIds[0] as number)).kind, 'again');
    assert.equal(
      scanCopyOnShelf(ctx, sessionId, barcode(hot.copyIds[2] as number)).kind,
      'on_loan',
    );
    assert.equal(
      scanCopyOnShelf(ctx, sessionId, barcode(old.copyIds[0] as number)).kind,
      'elsewhere',
    );
    assert.equal(scanCopyOnShelf(ctx, sessionId, 'B999999').kind, 'unknown');
    const report = shelfReport(db, sessionId);
    assert.equal(report.expected, 3);
    assert.equal(report.found, 1);
    assert.deepEqual(report.missing.map((m) => m.title).sort(), ['Calm Title', 'Hot Title']);
    assert.equal(report.discrepancies.length, 2);
    markCopyMissing(ctx, calm.copyIds[0] as number);
    assert.equal(getCopy(db, calm.copyIds[0] as number)?.status, 'lost');
    closeSession(ctx, sessionId);
    assert.throws(
      () => scanCopyOnShelf(ctx, sessionId, barcode(hot.copyIds[1] as number)),
      /closed/,
    );
  });

  it('is for librarians and admins only', () => {
    const { db } = scenario();
    assert.throws(() => startSession(ctxAt(db, '2026-01-12', 'assistant'), 'A1'), PermissionError);
  });
});
