import { all, get, run, scalar, tx, type Db } from '../db/index.ts';
import { computeDueDate, type SchoolCalendar } from './calendar.ts';
import { RuleError, audit, type Ctx } from './context.ts';
import { getCopy, type Copy } from './catalogue.ts';
import { diffDays, formatDate } from './dates.ts';
import { computeOverdueFine, type FineResult } from './fines.ts';
import { createFine, outstandingKes } from './ledger.ts';
import { getMember, type Member } from './members.ts';
import { assertCan } from './permissions.ts';
import { allocateHolds } from './reservations.ts';
import {
  loadCalendar,
  loadMemberTypes,
  loadSettings,
  type MemberTypeRule,
  type Settings,
} from './settings.ts';

export interface Rules {
  settings: Settings;
  calendar: SchoolCalendar;
  types: Map<string, MemberTypeRule>;
}

export function loadRules(db: Db): Rules {
  return {
    settings: loadSettings(db),
    calendar: loadCalendar(db),
    types: new Map(loadMemberTypes(db).map((t) => [t.type, t])),
  };
}

export interface LoanRow {
  id: number;
  copy_id: number;
  member_id: number;
  loaned_on: string;
  due_on: string;
  returned_on: string | null;
  status: 'open' | 'returned' | 'lost';
  renewals: number;
  loaned_by: string;
  returned_by: string;
}

export interface LoanView extends LoanRow {
  book_id: number;
  title: string;
  authors: string;
  barcode: string;
  accession_no: string;
  member_name: string;
  member_barcode: string;
  class_name: string;
  member_type: string;
  /** Open school days past the due date as of today (0 when not overdue). */
  openDaysLate: number;
  /** Fine accrued so far if the book came back today. */
  accruedKes: number;
  overdue: boolean;
}

const LOAN_VIEW_SQL = `
  SELECT l.*, c.book_id AS book_id, b.title AS title, b.authors AS authors, c.barcode AS barcode, c.accession_no AS accession_no,
         m.name AS member_name, m.barcode AS member_barcode, m.class_name AS class_name, m.type AS member_type
  FROM loans l
  JOIN copies c ON c.id = l.copy_id
  JOIN books b ON b.id = c.book_id
  JOIN members m ON m.id = l.member_id`;

type RawLoanView = Omit<LoanView, 'openDaysLate' | 'accruedKes' | 'overdue'>;

export function decorateLoan(rules: Rules, loan: RawLoanView, today: string): LoanView {
  if (loan.status !== 'open' || loan.due_on >= today)
    return { ...loan, openDaysLate: 0, accruedKes: 0, overdue: false };
  const f = computeOverdueFine(rules.calendar, rules.settings.fine, loan.due_on, today);
  return { ...loan, openDaysLate: f.openDaysLate, accruedKes: f.amountKes, overdue: true };
}

export function openLoansForMember(
  db: Db,
  memberId: number,
  today: string,
  rules: Rules = loadRules(db),
): LoanView[] {
  return all<RawLoanView>(
    db,
    `${LOAN_VIEW_SQL} WHERE l.member_id = ? AND l.status = 'open' ORDER BY l.due_on, l.id`,
    memberId,
  ).map((l) => decorateLoan(rules, l, today));
}

export function openLoanForCopy(db: Db, copyId: number): LoanRow | undefined {
  return get<LoanRow>(db, "SELECT * FROM loans WHERE copy_id = ? AND status = 'open'", copyId);
}

export function getLoanView(db: Db, id: number, today: string): LoanView | undefined {
  const raw = get<RawLoanView>(db, `${LOAN_VIEW_SQL} WHERE l.id = ?`, id);
  return raw ? decorateLoan(loadRules(db), raw, today) : undefined;
}

export function memberLoanHistory(db: Db, memberId: number, limit = 50): LoanView[] {
  return all<RawLoanView>(
    db,
    `${LOAN_VIEW_SQL} WHERE l.member_id = ? AND l.status <> 'open' ORDER BY l.id DESC LIMIT ?`,
    memberId,
    limit,
  ).map((l) => ({ ...l, openDaysLate: 0, accruedKes: 0, overdue: false }));
}

export function copyLoanHistory(db: Db, bookId: number, limit = 20): LoanView[] {
  return all<RawLoanView>(
    db,
    `${LOAN_VIEW_SQL} WHERE c.book_id = ? ORDER BY l.id DESC LIMIT ?`,
    bookId,
    limit,
  ).map((l) => ({
    ...l,
    openDaysLate: 0,
    accruedKes: 0,
    overdue: false,
  }));
}

export interface CheckoutResult {
  loanId: number;
  title: string;
  barcode: string;
  dueOn: string;
  /** Set when the nominal due date fell on a closed day and was moved. */
  rolledFrom: string | null;
  calendarGap: boolean;
  fulfilledReservation: boolean;
  loansNow: number;
  maxLoans: number;
}

function bookTitleOf(db: Db, bookId: number): string {
  return (
    get<{ title: string }>(db, 'SELECT title FROM books WHERE id = ?', bookId)?.title ??
    'Unknown title'
  );
}

/** Lends one copy to one member, enforcing every circulation rule inside a single transaction. */
export function checkOut(ctx: Ctx, memberId: number, copyId: number): CheckoutResult {
  return tx(ctx.db, () => {
    const member = getMember(ctx.db, memberId);
    if (!member) throw new RuleError('not_found', 'Member not found.');
    const copy = getCopy(ctx.db, copyId);
    if (!copy) throw new RuleError('not_found', 'Copy not found.');
    const rules = loadRules(ctx.db);
    const title = bookTitleOf(ctx.db, copy.book_id);

    if (member.status === 'suspended') {
      throw new RuleError(
        'member_suspended',
        `${member.name} is suspended${member.suspended_reason ? `: ${member.suspended_reason}` : ''}.`,
      );
    }
    let heldFor: number | null = null;
    switch (copy.status) {
      case 'lost':
        throw new RuleError(
          'copy_lost',
          `"${title}" (${copy.barcode}) is marked lost. Ask a librarian.`,
        );
      case 'withdrawn':
        throw new RuleError(
          'copy_withdrawn',
          `"${title}" (${copy.barcode}) has been withdrawn from the library.`,
        );
      case 'on_loan':
        throw new RuleError(
          'copy_on_loan',
          `"${title}" (${copy.barcode}) is already on loan. Return it first.`,
        );
      case 'on_hold': {
        const res = get<{ id: number; member_id: number; ready_until: string | null }>(
          ctx.db,
          "SELECT id, member_id, ready_until FROM reservations WHERE copy_id = ? AND status = 'ready'",
          copy.id,
        );
        if (!res || res.member_id !== memberId) {
          const who = res ? getMember(ctx.db, res.member_id)?.name : null;
          throw new RuleError(
            'copy_on_hold',
            `"${title}" is on the hold shelf${who ? ` for ${who}` : ''}.`,
          );
        }
        heldFor = res.id;
        break;
      }
      case 'available':
        break;
    }

    const owed = outstandingKes(ctx.db, memberId);
    const { blockFinesKes, blockOverdue } = rules.settings;
    if (blockFinesKes > 0 && owed >= blockFinesKes) {
      throw new RuleError(
        'fines_block',
        `${member.name} owes KES ${owed} in fines (limit KES ${blockFinesKes}). Clear or waive before lending.`,
      );
    }
    if (blockOverdue) {
      const late = scalar(
        ctx.db,
        "SELECT COUNT(*) FROM loans WHERE member_id = ? AND status = 'open' AND due_on < ?",
        memberId,
        ctx.today,
      );
      if (late > 0)
        throw new RuleError(
          'member_has_overdue',
          `${member.name} has ${late} overdue book${late === 1 ? '' : 's'}. Return them first.`,
        );
    }
    const rule = rules.types.get(member.type);
    if (!rule) throw new RuleError('type_invalid', 'This member has an unknown type.');
    const open = scalar(
      ctx.db,
      "SELECT COUNT(*) FROM loans WHERE member_id = ? AND status = 'open'",
      memberId,
    );
    if (open >= rule.maxLoans) {
      throw new RuleError(
        'limit_reached',
        `${member.name} already has ${open} of ${rule.maxLoans} books (${rule.label} limit).`,
      );
    }

    const due = computeDueDate(rules.calendar, ctx.today, rule.loanDays);
    const { id: loanId } = run(
      ctx.db,
      `INSERT INTO loans(copy_id, member_id, loaned_on, due_on, status, loaned_by) VALUES (?, ?, ?, ?, 'open', ?)`,
      copy.id,
      memberId,
      ctx.today,
      due.dueOn,
      ctx.actor.username,
    );
    run(ctx.db, "UPDATE copies SET status = 'on_loan' WHERE id = ?", copy.id);

    // Any reservation this member had for the title is now satisfied.
    const mine = all<{ id: number; copy_id: number | null; status: string }>(
      ctx.db,
      "SELECT id, copy_id, status FROM reservations WHERE book_id = ? AND member_id = ? AND status IN ('queued','ready')",
      copy.book_id,
      memberId,
    );
    let released = false;
    for (const r of mine) {
      run(
        ctx.db,
        "UPDATE reservations SET status = 'fulfilled', closed_on = ? WHERE id = ?",
        ctx.today,
        r.id,
      );
      audit(ctx, 'reservation.fulfil', 'reservation', r.id, { loanId });
      if (r.copy_id && r.copy_id !== copy.id) {
        run(
          ctx.db,
          "UPDATE copies SET status = 'available' WHERE id = ? AND status = 'on_hold'",
          r.copy_id,
        );
        released = true;
      }
    }
    if (released) allocateHolds(ctx, copy.book_id);

    audit(ctx, 'loan.checkout', 'loan', loanId, {
      copyId: copy.id,
      barcode: copy.barcode,
      memberId,
      dueOn: due.dueOn,
      rolledFrom: due.rolled ? due.nominal : null,
    });
    return {
      loanId,
      title,
      barcode: copy.barcode,
      dueOn: due.dueOn,
      rolledFrom: due.rolled ? due.nominal : null,
      calendarGap: due.calendarGap,
      fulfilledReservation: heldFor !== null || mine.length > 0,
      loansNow: open + 1,
      maxLoans: rule.maxLoans,
    };
  });
}

export interface ReturnResult {
  loanId: number;
  title: string;
  barcode: string;
  member: Member;
  daysKept: number;
  wasDue: string;
  fine: (FineResult & { fineId: number }) | null;
  /** Set when the returned copy went straight onto the hold shelf for someone. */
  holdFor: { memberName: string; className: string; readyUntil: string | null } | null;
}

export function returnCopy(ctx: Ctx, copyId: number): ReturnResult {
  return tx(ctx.db, () => {
    const copy = getCopy(ctx.db, copyId);
    if (!copy) throw new RuleError('not_found', 'Copy not found.');
    const title = bookTitleOf(ctx.db, copy.book_id);
    if (copy.status === 'lost')
      throw new RuleError(
        'copy_lost',
        `"${title}" (${copy.barcode}) is marked lost. A librarian can restore it if it has been found.`,
      );
    const loan = openLoanForCopy(ctx.db, copyId);
    if (!loan)
      throw new RuleError(
        'not_on_loan',
        `"${title}" (${copy.barcode}) is not on loan. It is already in the library.`,
      );
    const member = getMember(ctx.db, loan.member_id) as Member;
    const rules = loadRules(ctx.db);

    let fine: ReturnResult['fine'] = null;
    if (loan.due_on < ctx.today) {
      const f = computeOverdueFine(rules.calendar, rules.settings.fine, loan.due_on, ctx.today);
      if (f.amountKes > 0) {
        const fineId = createFine(ctx, {
          memberId: member.id,
          loanId: loan.id,
          kind: 'overdue',
          amountKes: f.amountKes,
          daysCharged: f.chargeableDays,
          note: f.capped ? 'Capped at the maximum' : '',
        });
        fine = { ...f, fineId };
      }
    }
    run(
      ctx.db,
      "UPDATE loans SET status = 'returned', returned_on = ?, returned_by = ? WHERE id = ?",
      ctx.today,
      ctx.actor.username,
      loan.id,
    );
    run(ctx.db, "UPDATE copies SET status = 'available' WHERE id = ?", copy.id);
    const holds = allocateHolds(ctx, copy.book_id);
    let holdFor: ReturnResult['holdFor'] = null;
    const mineHold = holds.find((h) => h.copy_id === copy.id);
    if (mineHold) {
      const m = getMember(ctx.db, mineHold.member_id);
      holdFor = {
        memberName: m?.name ?? 'a member',
        className: m?.class_name ?? '',
        readyUntil: mineHold.ready_until,
      };
    }
    audit(ctx, 'loan.return', 'loan', loan.id, {
      copyId: copy.id,
      barcode: copy.barcode,
      memberId: member.id,
      dueOn: loan.due_on,
      fineKes: fine?.amountKes ?? 0,
      holdFor: holdFor?.memberName ?? null,
    });
    return {
      loanId: loan.id,
      title,
      barcode: copy.barcode,
      member,
      daysKept: diffDays(loan.loaned_on, ctx.today),
      wasDue: loan.due_on,
      fine,
      holdFor,
    };
  });
}

export interface RenewResult {
  loanId: number;
  title: string;
  dueOn: string;
  rolledFrom: string | null;
  renewals: number;
  maxRenewals: number;
}

export function renewLoan(ctx: Ctx, loanId: number): RenewResult {
  return tx(ctx.db, () => {
    const loan = get<LoanRow>(ctx.db, 'SELECT * FROM loans WHERE id = ?', loanId);
    if (!loan || loan.status !== 'open') throw new RuleError('not_found', 'That loan is not open.');
    const member = getMember(ctx.db, loan.member_id) as Member;
    const copy = getCopy(ctx.db, loan.copy_id) as Copy;
    const title = bookTitleOf(ctx.db, copy.book_id);
    const rules = loadRules(ctx.db);
    const rule = rules.types.get(member.type);
    if (!rule) throw new RuleError('type_invalid', 'This member has an unknown type.');
    if (member.status === 'suspended')
      throw new RuleError('member_suspended', `${member.name} is suspended.`);
    if (loan.due_on < ctx.today)
      throw new RuleError(
        'overdue_no_renew',
        `"${title}" is overdue (due ${formatDate(loan.due_on)}). Return it instead.`,
      );
    if (loan.renewals >= rule.maxRenewals) {
      throw new RuleError(
        'renewal_limit',
        `"${title}" has already been renewed ${loan.renewals} time${loan.renewals === 1 ? '' : 's'} (${rule.label} limit ${rule.maxRenewals}).`,
      );
    }
    if (
      scalar(
        ctx.db,
        "SELECT COUNT(*) FROM reservations WHERE book_id = ? AND status = 'queued'",
        copy.book_id,
      ) > 0
    ) {
      throw new RuleError(
        'reserved_by_other',
        `Someone is waiting for "${title}", so it cannot be renewed.`,
      );
    }
    const { blockFinesKes } = rules.settings;
    const owed = outstandingKes(ctx.db, member.id);
    if (blockFinesKes > 0 && owed >= blockFinesKes) {
      throw new RuleError(
        'fines_block',
        `${member.name} owes KES ${owed} in fines. Clear them before renewing.`,
      );
    }
    const due = computeDueDate(rules.calendar, ctx.today, rule.loanDays);
    run(
      ctx.db,
      'UPDATE loans SET due_on = ?, renewals = renewals + 1 WHERE id = ?',
      due.dueOn,
      loanId,
    );
    audit(ctx, 'loan.renew', 'loan', loanId, {
      memberId: member.id,
      oldDue: loan.due_on,
      newDue: due.dueOn,
    });
    return {
      loanId,
      title,
      dueOn: due.dueOn,
      rolledFrom: due.rolled ? due.nominal : null,
      renewals: loan.renewals + 1,
      maxRenewals: rule.maxRenewals,
    };
  });
}

export interface LostResult {
  title: string;
  replacementKes: number;
  overdueKes: number;
}

/** A borrowed copy is not coming back: charge the replacement cost (plus any overdue fine so far). */
export function markLost(ctx: Ctx, loanId: number): LostResult {
  assertCan(ctx.actor.role, 'lost.mark');
  return tx(ctx.db, () => {
    const loan = get<LoanRow>(ctx.db, 'SELECT * FROM loans WHERE id = ?', loanId);
    if (!loan || loan.status !== 'open') throw new RuleError('not_found', 'That loan is not open.');
    const copy = getCopy(ctx.db, loan.copy_id) as Copy;
    const title = bookTitleOf(ctx.db, copy.book_id);
    const rules = loadRules(ctx.db);
    let overdueKes = 0;
    if (loan.due_on < ctx.today) {
      const f = computeOverdueFine(rules.calendar, rules.settings.fine, loan.due_on, ctx.today);
      overdueKes = f.amountKes;
      if (overdueKes > 0) {
        createFine(ctx, {
          memberId: loan.member_id,
          loanId,
          kind: 'overdue',
          amountKes: overdueKes,
          daysCharged: f.chargeableDays,
          note: 'Overdue until reported lost',
        });
      }
    }
    const replacementKes = copy.price_kes ?? rules.settings.lostDefaultCostKes;
    createFine(ctx, {
      memberId: loan.member_id,
      loanId,
      kind: 'lost',
      amountKes: replacementKes,
      note: 'Replacement cost',
    });
    run(
      ctx.db,
      "UPDATE loans SET status = 'lost', returned_on = ?, returned_by = ? WHERE id = ?",
      ctx.today,
      ctx.actor.username,
      loanId,
    );
    run(ctx.db, "UPDATE copies SET status = 'lost' WHERE id = ?", copy.id);
    audit(ctx, 'loan.lost', 'loan', loanId, {
      copyId: copy.id,
      memberId: loan.member_id,
      replacementKes,
      overdueKes,
    });
    return { title, replacementKes, overdueKes };
  });
}

/** The lost copy turned up. Put it back on the shelf and waive whatever is still owed for its replacement. */
export function recoverLost(ctx: Ctx, copyId: number): { waivedKes: number; refundDueKes: number } {
  assertCan(ctx.actor.role, 'lost.mark');
  return tx(ctx.db, () => {
    const copy = getCopy(ctx.db, copyId);
    if (!copy || copy.status !== 'lost')
      throw new RuleError('not_lost', 'That copy is not marked lost.');
    const loan = get<LoanRow>(
      ctx.db,
      "SELECT * FROM loans WHERE copy_id = ? AND status = 'lost' ORDER BY id DESC LIMIT 1",
      copyId,
    );
    let waivedKes = 0;
    let refundDueKes = 0;
    if (loan) {
      const fine = get<{ id: number; amount_kes: number; paid_kes: number; waived_kes: number }>(
        ctx.db,
        "SELECT id, amount_kes, paid_kes, waived_kes FROM fines WHERE loan_id = ? AND kind = 'lost' ORDER BY id DESC LIMIT 1",
        loan.id,
      );
      if (fine) {
        waivedKes = fine.amount_kes - fine.paid_kes - fine.waived_kes;
        refundDueKes = fine.paid_kes;
        run(
          ctx.db,
          'UPDATE fines SET waived_kes = waived_kes + ?, note = ? WHERE id = ?',
          waivedKes,
          'Copy found and restored',
          fine.id,
        );
      }
    }
    run(ctx.db, "UPDATE copies SET status = 'available' WHERE id = ?", copyId);
    audit(ctx, 'copy.recovered', 'copy', copyId, {
      loanId: loan?.id ?? null,
      waivedKes,
      refundDueKes,
    });
    allocateHolds(ctx, copy.book_id);
    return { waivedKes, refundDueKes };
  });
}
