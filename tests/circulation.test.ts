import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, scalar, run } from '../src/db/index.ts';
import {
  checkOut,
  markLost,
  openLoansForMember,
  recoverLost,
  renewLoan,
  returnCopy,
} from '../src/domain/circulation.ts';
import { addCopies, getCopy } from '../src/domain/catalogue.ts';
import { RuleError } from '../src/domain/context.ts';
import {
  collectFine,
  listMemberFines,
  outstandingKes,
  waiveFine,
  writeOffFine,
} from '../src/domain/ledger.ts';
import { suspendMember, reinstateMember } from '../src/domain/members.ts';
import { PermissionError } from '../src/domain/permissions.ts';
import {
  cancelReservation,
  expireHolds,
  listActiveReservations,
  reserve,
} from '../src/domain/reservations.ts';
import { addBook, addMember, ctxAt, testDb } from './helpers.ts';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RuleError) return e.code;
    throw e;
  }
  return 'no error';
};

describe('checking out', () => {
  it('lends an available copy and sets the due date from the member type', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Safari Tales');
    const amina = addMember(ctx, 'Amina', 'student');
    const r = checkOut(ctx, amina, copyIds[0] as number);
    assert.equal(r.dueOn, '2026-01-26');
    assert.equal(r.loansNow, 1);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'on_loan');
    assert.equal(openLoansForMember(db, amina, '2026-01-12').length, 1);
  });

  it('gives teachers a longer loan period', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Pedagogy');
    const t = addMember(ctx, 'Mr Otieno', 'teacher', '');
    assert.equal(checkOut(ctx, t, copyIds[0] as number).dueOn, '2026-02-09');
  });

  it('refuses a copy that is already on loan', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'One copy');
    const a = addMember(ctx, 'A');
    const b = addMember(ctx, 'B');
    checkOut(ctx, a, copyIds[0] as number);
    assert.equal(
      code(() => checkOut(ctx, b, copyIds[0] as number)),
      'copy_on_loan',
    );
    assert.equal(scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open'"), 1);
  });

  it('enforces the borrowing limit by member type', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Many', 5);
    const s = addMember(ctx, 'Student');
    for (let i = 0; i < 3; i++) checkOut(ctx, s, copyIds[i] as number);
    assert.equal(
      code(() => checkOut(ctx, s, copyIds[3] as number)),
      'limit_reached',
    );
    const c = addMember(ctx, 'Visitor', 'community', '');
    checkOut(ctx, c, copyIds[3] as number);
    checkOut(ctx, c, copyIds[4] as number);
    const { copyIds: more } = addBook(ctx, 'Third');
    assert.equal(
      code(() => checkOut(ctx, c, more[0] as number)),
      'limit_reached',
    );
  });

  it('refuses suspended members and allows them back once reinstated', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Book');
    const m = addMember(ctx, 'Naughty');
    suspendMember(ctx, m, 'Lost two books');
    assert.equal(
      code(() => checkOut(ctx, m, copyIds[0] as number)),
      'member_suspended',
    );
    reinstateMember(ctx, m);
    assert.equal(
      code(() => checkOut(ctx, m, copyIds[0] as number)),
      'no error',
    );
  });

  it('requires a reason to suspend', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const m = addMember(ctx, 'M');
    assert.equal(
      code(() => suspendMember(ctx, m, '  ')),
      'reason_required',
    );
  });

  it('refuses lost and withdrawn copies', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Gone', 2);
    const m = addMember(ctx, 'M');
    run(db, "UPDATE copies SET status = 'lost' WHERE id = ?", copyIds[0] as number);
    run(db, "UPDATE copies SET status = 'withdrawn' WHERE id = ?", copyIds[1] as number);
    assert.equal(
      code(() => checkOut(ctx, m, copyIds[0] as number)),
      'copy_lost',
    );
    assert.equal(
      code(() => checkOut(ctx, m, copyIds[1] as number)),
      'copy_withdrawn',
    );
  });

  it('blocks borrowing while another book is overdue', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Late', 2);
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    assert.equal(
      code(() => checkOut(ctxAt(db, '2026-01-27'), m, copyIds[1] as number)),
      'member_has_overdue',
    );
  });

  it('blocks borrowing when unpaid fines reach the threshold, and unblocks after a waiver', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Fines', 3);
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    const late = ctxAt(db, '2026-03-31');
    const r = returnCopy(late, copyIds[0] as number);
    assert.equal(r.fine?.amountKes, 300);
    assert.equal(
      code(() => checkOut(late, m, copyIds[1] as number)),
      'fines_block',
    );
    const fine = listMemberFines(db, m)[0];
    waiveFine(late, fine?.id as number, 150, 'Hardship case approved by the head teacher');
    assert.equal(outstandingKes(db, m), 150);
    assert.equal(
      code(() => checkOut(late, m, copyIds[1] as number)),
      'no error',
    );
  });

  it('rolls a due date that lands on a holiday and reports it', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-02-02');
    const { copyIds } = addBook(ctx, 'Half-term read');
    const m = addMember(ctx, 'M');
    const r = checkOut(ctx, m, copyIds[0] as number);
    assert.equal(r.dueOn, '2026-02-23');
    assert.equal(r.rolledFrom, '2026-02-16');
  });
});

describe('returning', () => {
  it('returns a copy on time with no fine', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'On time');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    const r = returnCopy(ctxAt(db, '2026-01-26'), copyIds[0] as number);
    assert.equal(r.fine, null);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'available');
    assert.equal(openLoansForMember(db, m, '2026-01-26').length, 0);
  });

  it('charges only open school days when late', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-30');
    const { copyIds } = addBook(ctx, 'Half-term late');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number); // due Fri 13 Feb
    const r = returnCopy(ctxAt(db, '2026-02-25'), copyIds[0] as number); // open days after: 23, 24, 25
    assert.equal(r.fine?.chargeableDays, 2);
    assert.equal(r.fine?.amountKes, 20);
    const fine = listMemberFines(db, m)[0];
    assert.equal(fine?.kind, 'overdue');
    assert.equal(fine?.amount_kes, 20);
    assert.equal(fine?.loan_id, r.loanId);
  });

  it('says so when the copy is not on loan', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Shelf');
    assert.equal(
      code(() => returnCopy(ctx, copyIds[0] as number)),
      'not_on_loan',
    );
  });

  it('cannot return a copy twice', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Twice');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    returnCopy(ctx, copyIds[0] as number);
    assert.equal(
      code(() => returnCopy(ctx, copyIds[0] as number)),
      'not_on_loan',
    );
  });

  it('keeps one open loan per copy at the database level', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Unique');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    assert.throws(() =>
      run(
        db,
        "INSERT INTO loans(copy_id, member_id, loaned_on, due_on, status) VALUES (?, ?, '2026-01-12', '2026-01-26', 'open')",
        copyIds[0] as number,
        m,
      ),
    );
  });
});

describe('renewals', () => {
  it('extends the due date from today', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Renew');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    const r = renewLoan(ctxAt(db, '2026-01-20'), loan.loanId);
    assert.equal(r.dueOn, '2026-02-03');
    assert.equal(r.renewals, 1);
  });

  it('stops at the renewal limit', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Renew limit');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    renewLoan(ctxAt(db, '2026-01-20'), loan.loanId);
    assert.equal(
      code(() => renewLoan(ctxAt(db, '2026-01-21'), loan.loanId)),
      'renewal_limit',
    );
  });

  it('refuses to renew an overdue loan', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Overdue renew');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    assert.equal(
      code(() => renewLoan(ctxAt(db, '2026-01-27'), loan.loanId)),
      'overdue_no_renew',
    );
  });

  it('refuses to renew a book somebody is waiting for', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Wanted');
    const a = addMember(ctx, 'A');
    const b = addMember(ctx, 'B');
    const loan = checkOut(ctx, a, copyIds[0] as number);
    reserve(ctx, bookId, b);
    assert.equal(
      code(() => renewLoan(ctx, loan.loanId)),
      'reserved_by_other',
    );
  });

  it('refuses a closed loan', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Closed');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    returnCopy(ctx, copyIds[0] as number);
    assert.equal(
      code(() => renewLoan(ctx, loan.loanId)),
      'not_found',
    );
  });
});

describe('reservations', () => {
  it('cannot reserve while a copy is on the shelf', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId } = addBook(ctx, 'Available');
    const m = addMember(ctx, 'M');
    assert.equal(
      code(() => reserve(ctx, bookId, m)),
      'copy_available',
    );
  });

  it('queues in order and puts the returned copy on hold for the first in line', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Popular');
    const [holder, first, second] = [
      addMember(ctx, 'Holder'),
      addMember(ctx, 'First'),
      addMember(ctx, 'Second'),
    ] as [number, number, number];
    checkOut(ctx, holder, copyIds[0] as number);
    reserve(ctx, bookId, first);
    reserve(ctx, bookId, second);
    assert.deepEqual(
      listActiveReservations(db).map((r) => r.position),
      [1, 2],
    );
    const ret = returnCopy(ctxAt(db, '2026-01-14'), copyIds[0] as number);
    assert.equal(ret.holdFor?.memberName, 'First');
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'on_hold');
    // Second cannot take the held copy; First can.
    assert.equal(
      code(() => checkOut(ctxAt(db, '2026-01-14'), second, copyIds[0] as number)),
      'copy_on_hold',
    );
    const out = checkOut(ctxAt(db, '2026-01-15'), first, copyIds[0] as number);
    assert.equal(out.fulfilledReservation, true);
    assert.equal(listActiveReservations(db).length, 1);
    assert.equal(listActiveReservations(db)[0]?.position, 1);
  });

  it('refuses duplicate reservations and reserving a book you already hold', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Dup');
    const a = addMember(ctx, 'A');
    const b = addMember(ctx, 'B');
    checkOut(ctx, a, copyIds[0] as number);
    assert.equal(
      code(() => reserve(ctx, bookId, a)),
      'already_borrowing',
    );
    reserve(ctx, bookId, b);
    assert.equal(
      code(() => reserve(ctx, bookId, b)),
      'already_reserved',
    );
  });

  it('expires an uncollected hold after the hold period and passes it on', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Expiry');
    const [holder, first, second] = [
      addMember(ctx, 'Holder'),
      addMember(ctx, 'First'),
      addMember(ctx, 'Second'),
    ] as [number, number, number];
    checkOut(ctx, holder, copyIds[0] as number);
    reserve(ctx, bookId, first);
    reserve(ctx, bookId, second);
    returnCopy(ctxAt(db, '2026-01-14'), copyIds[0] as number); // Wed: hold_days = 3 open days -> Mon 19
    const res = listActiveReservations(db).find((r) => r.status === 'ready');
    assert.equal(res?.ready_until, '2026-01-19');
    assert.equal(expireHolds(ctxAt(db, '2026-01-19')), 0, 'still collectable on the last day');
    assert.equal(expireHolds(ctxAt(db, '2026-01-20')), 1);
    const now = listActiveReservations(db);
    assert.equal(now.length, 1);
    assert.equal(now[0]?.member_name, 'Second');
    assert.equal(now[0]?.status, 'ready');
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'on_hold');
  });

  it('frees the copy when the last reservation expires or is cancelled', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Free again');
    const [holder, waiting] = [addMember(ctx, 'Holder'), addMember(ctx, 'Waiting')] as [
      number,
      number,
    ];
    checkOut(ctx, holder, copyIds[0] as number);
    const rid = reserve(ctx, bookId, waiting);
    returnCopy(ctx, copyIds[0] as number);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'on_hold');
    cancelReservation(ctx, rid);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'available');
    assert.equal(listActiveReservations(db).length, 0);
  });

  it('gives a newly added copy to the person waiting', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Restock');
    const [holder, waiting] = [addMember(ctx, 'Holder'), addMember(ctx, 'Waiting')] as [
      number,
      number,
    ];
    checkOut(ctx, holder, copyIds[0] as number);
    reserve(ctx, bookId, waiting);
    const [fresh] = addCopies(ctx, bookId, { count: 1, location: 'A1' });
    assert.equal(getCopy(db, fresh as number)?.status, 'on_hold');
    assert.equal(listActiveReservations(db)[0]?.status, 'ready');
  });

  it('refuses reservations from suspended members', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { bookId, copyIds } = addBook(ctx, 'Susp');
    const a = addMember(ctx, 'A');
    const b = addMember(ctx, 'B');
    checkOut(ctx, a, copyIds[0] as number);
    suspendMember(ctx, b, 'Unpaid fines');
    assert.equal(
      code(() => reserve(ctx, bookId, b)),
      'member_suspended',
    );
  });
});

describe('lost books, fines and waivers', () => {
  it('charges the replacement cost and closes the loan', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Pricey', 1, { priceKes: 950 });
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    const r = markLost(ctxAt(db, '2026-02-02'), loan.loanId);
    assert.equal(r.replacementKes, 950);
    assert.ok(r.overdueKes > 0);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'lost');
    const fines = listMemberFines(db, m);
    assert.equal(fines.length, 2);
    assert.equal(outstandingKes(db, m), 950 + r.overdueKes);
  });

  it('uses the default replacement cost when the copy has no price', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'No price');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    assert.equal(markLost(ctx, loan.loanId).replacementKes, 800);
  });

  it('only librarians and admins can mark a book lost', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Perm');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    assert.throws(
      () => markLost(ctxAt(db, '2026-01-12', 'assistant'), loan.loanId),
      PermissionError,
    );
  });

  it('restores a found copy and waives what is still owed', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Found', 1, { priceKes: 500 });
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    markLost(ctx, loan.loanId);
    const lost = listMemberFines(db, m).find((f) => f.kind === 'lost');
    collectFine(ctx, lost?.id as number, 200);
    const r = recoverLost(ctx, copyIds[0] as number);
    assert.equal(r.waivedKes, 300);
    assert.equal(r.refundDueKes, 200);
    assert.equal(getCopy(db, copyIds[0] as number)?.status, 'available');
    assert.equal(outstandingKes(db, m), 0);
  });

  it('records payments and refuses overpayment', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Pay');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    returnCopy(ctxAt(db, '2026-02-02'), copyIds[0] as number); // 14 days late? due 26 Jan
    const fine = listMemberFines(db, m)[0];
    assert.ok(fine && fine.amount_kes > 0);
    assert.equal(
      code(() => collectFine(ctx, fine.id, fine.amount_kes + 1)),
      'amount_too_high',
    );
    assert.equal(
      code(() => collectFine(ctx, fine.id, 0)),
      'amount_invalid',
    );
    collectFine(ctx, fine.id, fine.amount_kes);
    assert.equal(outstandingKes(db, m), 0);
  });

  it('requires a real reason to waive and limits the waiver to the balance', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Waive');
    const m = addMember(ctx, 'M');
    checkOut(ctx, m, copyIds[0] as number);
    returnCopy(ctxAt(db, '2026-02-02'), copyIds[0] as number);
    const fine = listMemberFines(db, m)[0];
    assert.equal(
      code(() => waiveFine(ctx, fine?.id as number, 10, '')),
      'reason_required',
    );
    assert.equal(
      code(() => waiveFine(ctx, fine?.id as number, 10_000, 'Family bereavement')),
      'amount_too_high',
    );
    waiveFine(ctx, fine?.id as number, 10, 'Family bereavement');
    const logged = get<{ detail: string }>(
      db,
      "SELECT detail FROM audit_log WHERE action = 'fine.waive'",
    );
    assert.match(logged?.detail ?? '', /Family bereavement/);
  });

  it('assistants cannot waive; only admins can write off', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Perms', 1, { priceKes: 400 });
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    markLost(ctx, loan.loanId);
    const fine = listMemberFines(db, m).find((f) => f.kind === 'lost');
    assert.throws(
      () => waiveFine(ctxAt(db, '2026-01-12', 'assistant'), fine?.id as number, 10, 'because'),
      PermissionError,
    );
    assert.throws(() => writeOffFine(ctx, fine?.id as number, 'uncollectable'), PermissionError);
    writeOffFine(ctxAt(db, '2026-01-12', 'admin'), fine?.id as number, 'Family left the school');
    assert.equal(outstandingKes(db, m), 0);
  });
});

describe('audit trail', () => {
  it('records every loan, return, renewal, fine and waiver with the actor', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Audited');
    const m = addMember(ctx, 'M');
    const loan = checkOut(ctx, m, copyIds[0] as number);
    renewLoan(ctxAt(db, '2026-01-20'), loan.loanId);
    returnCopy(ctxAt(db, '2026-02-12'), copyIds[0] as number);
    const fine = listMemberFines(db, m)[0];
    waiveFine(ctx, fine?.id as number, 10, 'Goodwill');
    const actions = all<{ action: string }>(db, 'SELECT action FROM audit_log ORDER BY id').map(
      (r) => r.action,
    );
    for (const expected of [
      'loan.checkout',
      'loan.renew',
      'loan.return',
      'fine.create',
      'fine.waive',
    ]) {
      assert.ok(actions.includes(expected), `missing ${expected}`);
    }
    assert.equal(
      scalar(db, "SELECT COUNT(*) FROM audit_log WHERE username = 'test-librarian'") > 0,
      true,
    );
  });

  it('rolls everything back when a rule fails mid-transaction', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const { copyIds } = addBook(ctx, 'Atomic');
    const a = addMember(ctx, 'A');
    const b = addMember(ctx, 'B');
    checkOut(ctx, a, copyIds[0] as number);
    const before = scalar(db, 'SELECT COUNT(*) FROM audit_log');
    assert.equal(
      code(() => checkOut(ctx, b, copyIds[0] as number)),
      'copy_on_loan',
    );
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM audit_log'), before);
  });
});
