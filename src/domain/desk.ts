import { all, scalar } from '../db/index.ts';
import { COPY_BARCODE, copyByBarcode } from './catalogue.ts';
import {
  checkOut,
  loadRules,
  openLoanForCopy,
  openLoansForMember,
  renewLoan,
  returnCopy,
} from './circulation.ts';
import { RuleError, type Ctx } from './context.ts';
import { formatDate } from './dates.ts';
import { looksLikeIsbn } from './isbn.ts';
import { outstandingKes } from './ledger.ts';
import {
  MEMBER_BARCODE,
  getMember,
  memberByBarcode,
  searchMembers,
  type Member,
} from './members.ts';
import { listMemberReservations } from './reservations.ts';

export type FeedbackKind = 'success' | 'warn' | 'error' | 'info';

export interface Feedback {
  kind: FeedbackKind;
  message: string;
  detail?: string;
}

export interface ScanOutcome {
  /** The member now loaded at the desk (null after "done"). */
  memberId: number | null;
  feedback: Feedback;
  /** When a typed name matched several members. */
  candidates: Member[];
}

const CLEAR_WORDS = new Set(['DONE', 'CLEAR', 'NEXT']);

function memberFeedback(ctx: Ctx, m: Member): Feedback {
  const rules = loadRules(ctx.db);
  const rule = rules.types.get(m.type);
  const loans = openLoansForMember(ctx.db, m.id, ctx.today, rules);
  const late = loans.filter((l) => l.overdue).length;
  const owed = outstandingKes(ctx.db, m.id);
  const holds = listMemberReservations(ctx.db, m.id).filter((r) => r.status === 'ready');
  const base = `${m.class_name ? `${m.class_name} · ` : ''}${loans.length} of ${rule?.maxLoans ?? '?'} books out`;
  if (m.status === 'suspended')
    return {
      kind: 'error',
      message: `${m.name} is suspended`,
      detail: m.suspended_reason || 'No lending until a librarian reinstates this member.',
    };
  const notes: string[] = [];
  if (late) notes.push(`${late} overdue`);
  if (owed > 0) notes.push(`owes KES ${owed}`);
  if (holds.length)
    notes.push(
      `${holds.length} hold${holds.length === 1 ? '' : 's'} ready: ${holds.map((h) => h.title).join(', ')}`,
    );
  const blocked = rules.settings.blockOverdue && late > 0;
  const fineBlocked = rules.settings.blockFinesKes > 0 && owed >= rules.settings.blockFinesKes;
  if (blocked || fineBlocked) {
    return {
      kind: 'warn',
      message: `${m.name}: cannot borrow yet`,
      detail: `${base}. ${notes.join(', ')}. Returns are still fine.`,
    };
  }
  return {
    kind: notes.length ? 'warn' : 'info',
    message: m.name,
    detail: notes.length ? `${base}. ${notes.join(', ')}.` : `${base}. Scan the books.`,
  };
}

/**
 * The desk's brain. One text box, many meanings:
 *   member card -> load the member;  book label -> lend it to that member, or return it if it is out;
 *   "DONE" -> clear the member;  anything else -> search members by number or name.
 */
export function processScan(
  ctx: Ctx,
  currentMemberId: number | null,
  rawCode: string,
): ScanOutcome {
  const code = rawCode.trim();
  const current = currentMemberId ? getMember(ctx.db, currentMemberId) : undefined;
  const memberId = current ? current.id : null;
  const stay = (feedback: Feedback, candidates: Member[] = []): ScanOutcome => ({
    memberId,
    feedback,
    candidates,
  });

  if (!code)
    return stay({
      kind: 'info',
      message: current ? `Ready for ${current.name}` : 'Scan a member card or a book',
    });
  const upper = code.toUpperCase();

  if (CLEAR_WORDS.has(upper))
    return {
      memberId: null,
      feedback: {
        kind: 'info',
        message: 'Ready for the next member',
        detail: 'Scan a card to start, or scan a book on its own to return it.',
      },
      candidates: [],
    };

  try {
    if (MEMBER_BARCODE.test(upper)) {
      const m = memberByBarcode(ctx.db, upper);
      if (!m)
        return stay({
          kind: 'error',
          message: `Unknown member card ${upper}`,
          detail: 'This card is not in the system. Check the number or ask a librarian.',
        });
      return { memberId: m.id, feedback: memberFeedback(ctx, m), candidates: [] };
    }

    if (COPY_BARCODE.test(upper)) {
      const copy = copyByBarcode(ctx.db, upper);
      if (!copy)
        return stay({
          kind: 'error',
          message: `Unknown book label ${upper}`,
          detail: 'No copy has this barcode. Is the label from another library?',
        });
      const loan = openLoanForCopy(ctx.db, copy.id);
      if (loan) {
        const r = returnCopy(ctx, copy.id);
        const who = `${r.member.name}${r.member.class_name ? ` (${r.member.class_name})` : ''}`;
        if (r.fine) {
          const f = r.fine;
          return stay({
            kind: 'warn',
            message: `Returned late: ${r.title}`,
            detail: `${who}. Fine KES ${f.amountKes} for ${f.chargeableDays} open day${f.chargeableDays === 1 ? '' : 's'} late${f.capped ? ' (capped)' : ''}.${r.holdFor ? ` Now on the hold shelf for ${r.holdFor.memberName}.` : ''}`,
          });
        }
        const lateNoFine =
          r.wasDue < ctx.today ? ' Late, but inside the grace period, so no fine.' : '';
        if (r.holdFor)
          return stay({
            kind: 'info',
            message: `Returned: ${r.title}. Put it on the hold shelf`,
            detail: `Reserved by ${r.holdFor.memberName}${r.holdFor.className ? ` (${r.holdFor.className})` : ''}, collect by ${r.holdFor.readyUntil ? formatDate(r.holdFor.readyUntil) : 'soon'}.`,
          });
        return stay({
          kind: 'success',
          message: `Returned: ${r.title}`,
          detail: `From ${who}.${lateNoFine}`,
        });
      }
      if (copy.status === 'lost')
        return stay({
          kind: 'warn',
          message: `${copy.barcode} is marked lost`,
          detail: 'If it has been found, a librarian can restore it from the catalogue page.',
        });
      if (!current)
        return stay({
          kind: 'error',
          message: 'Scan a member card first',
          detail: `Book ${copy.barcode} is on the shelf. Scan who is borrowing it, then scan the book again.`,
        });
      const out = checkOut(ctx, current.id, copy.id);
      const slotsLeft = out.maxLoans - out.loansNow;
      const rolled = out.rolledFrom
        ? ` School is closed on ${formatDate(out.rolledFrom)}, so the due date moved.`
        : '';
      const gap = out.calendarGap
        ? ' The school calendar has no open days after this date: check the term dates.'
        : '';
      return stay({
        kind: out.calendarGap ? 'warn' : 'success',
        message: `Lent: ${out.title}`,
        detail: `Due ${formatDate(out.dueOn)}. ${out.loansNow} of ${out.maxLoans} books${slotsLeft === 0 ? ' (that is their last one)' : ''}.${rolled}${gap}`,
      });
    }

    if (looksLikeIsbn(code)) {
      return stay({
        kind: 'warn',
        message: 'That is an ISBN, not a library label',
        detail:
          'Scan the Maktaba label on the book (it starts with B), not the printed barcode on the back cover.',
      });
    }

    // Typed text: an admission/member number, then a name.
    const exact = ctx.db
      .prepare('SELECT id FROM members WHERE member_no = ? COLLATE NOCASE')
      .get(code) as { id: number } | undefined;
    if (exact) {
      const m = getMember(ctx.db, exact.id) as Member;
      return { memberId: m.id, feedback: memberFeedback(ctx, m), candidates: [] };
    }
    const found = searchMembers(ctx.db, code, 8);
    if (found.length === 1) {
      const m = found[0] as Member;
      return { memberId: m.id, feedback: memberFeedback(ctx, m), candidates: [] };
    }
    if (found.length > 1)
      return stay(
        {
          kind: 'warn',
          message: `${found.length} members match "${code}"`,
          detail: 'Pick one below, or type more of the name.',
        },
        found,
      );
    return stay({
      kind: 'error',
      message: `Nothing found for "${code}"`,
      detail: 'Scan a member card or book label, or type a member number or name.',
    });
  } catch (err) {
    if (err instanceof RuleError) return stay({ kind: 'error', message: err.message });
    throw err;
  }
}

export function renewAtDesk(ctx: Ctx, memberId: number | null, loanId: number): ScanOutcome {
  try {
    const r = renewLoan(ctx, loanId);
    return {
      memberId,
      candidates: [],
      feedback: {
        kind: 'success',
        message: `Renewed: ${r.title}`,
        detail: `New due date ${formatDate(r.dueOn)}. Renewal ${r.renewals} of ${r.maxRenewals}.${r.rolledFrom ? ` School is closed on ${formatDate(r.rolledFrom)}, so the date moved.` : ''}`,
      },
    };
  } catch (err) {
    if (err instanceof RuleError)
      return { memberId, candidates: [], feedback: { kind: 'error', message: err.message } };
    throw err;
  }
}

export interface DeskEvent {
  id: number;
  action: string;
  at: string;
  title: string | null;
  member: string | null;
}

export function recentDeskEvents(ctx: Ctx, limit = 8): DeskEvent[] {
  return all<DeskEvent>(
    ctx.db,
    `SELECT a.id AS id, a.action AS action, a.at AS at, b.title AS title, m.name AS member
     FROM audit_log a
     LEFT JOIN copies c ON c.barcode = json_extract(a.detail, '$.barcode')
     LEFT JOIN books b ON b.id = c.book_id
     LEFT JOIN members m ON m.id = json_extract(a.detail, '$.memberId')
     WHERE a.action IN ('loan.checkout', 'loan.return')
     ORDER BY a.id DESC LIMIT ?`,
    limit,
  );
}

export function todaysDeskCounts(ctx: Ctx): { lent: number; returned: number } {
  return {
    lent: scalar(
      ctx.db,
      "SELECT COUNT(*) FROM audit_log WHERE action = 'loan.checkout' AND business_date = ?",
      ctx.today,
    ),
    returned: scalar(
      ctx.db,
      "SELECT COUNT(*) FROM audit_log WHERE action = 'loan.return' AND business_date = ?",
      ctx.today,
    ),
  };
}
