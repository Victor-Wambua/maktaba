import { all, get, run, scalar, tx, type Db } from '../db/index.ts';
import { RuleError, audit, type Ctx } from './context.ts';
import { assertCan } from './permissions.ts';

export interface FineRow {
  id: number;
  member_id: number;
  loan_id: number | null;
  kind: 'overdue' | 'lost';
  amount_kes: number;
  paid_kes: number;
  waived_kes: number;
  days_charged: number;
  note: string;
  created_on: string;
}

export interface FineWithTitle extends FineRow {
  title: string | null;
  member_name: string;
  class_name: string;
}

export const balanceOf = (f: Pick<FineRow, 'amount_kes' | 'paid_kes' | 'waived_kes'>): number =>
  f.amount_kes - f.paid_kes - f.waived_kes;

export function getFine(db: Db, id: number): FineRow | undefined {
  return get<FineRow>(db, 'SELECT * FROM fines WHERE id = ?', id);
}

export function listMemberFines(db: Db, memberId: number): FineWithTitle[] {
  return all<FineWithTitle>(
    db,
    `SELECT f.*, b.title AS title, m.name AS member_name, m.class_name AS class_name
     FROM fines f
     JOIN members m ON m.id = f.member_id
     LEFT JOIN loans l ON l.id = f.loan_id
     LEFT JOIN copies c ON c.id = l.copy_id
     LEFT JOIN books b ON b.id = c.book_id
     WHERE f.member_id = ? ORDER BY f.id DESC`,
    memberId,
  );
}

export function listOutstandingFines(db: Db): FineWithTitle[] {
  return all<FineWithTitle>(
    db,
    `SELECT f.*, b.title AS title, m.name AS member_name, m.class_name AS class_name
     FROM fines f
     JOIN members m ON m.id = f.member_id
     LEFT JOIN loans l ON l.id = f.loan_id
     LEFT JOIN copies c ON c.id = l.copy_id
     LEFT JOIN books b ON b.id = c.book_id
     WHERE f.amount_kes - f.paid_kes - f.waived_kes > 0
     ORDER BY m.name, f.id`,
  );
}

export function outstandingKes(db: Db, memberId: number): number {
  return scalar(
    db,
    'SELECT COALESCE(SUM(amount_kes - paid_kes - waived_kes), 0) FROM fines WHERE member_id = ?',
    memberId,
  );
}

export function createFine(
  ctx: Ctx,
  f: {
    memberId: number;
    loanId: number | null;
    kind: 'overdue' | 'lost';
    amountKes: number;
    daysCharged?: number;
    note?: string;
  },
): number {
  if (!Number.isInteger(f.amountKes) || f.amountKes < 0)
    throw new RuleError('amount_invalid', 'Fine amounts are whole shillings.');
  const { id } = run(
    ctx.db,
    `INSERT INTO fines(member_id, loan_id, kind, amount_kes, days_charged, note, created_on)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    f.memberId,
    f.loanId,
    f.kind,
    f.amountKes,
    f.daysCharged ?? 0,
    f.note ?? '',
    ctx.today,
  );
  audit(ctx, 'fine.create', 'fine', id, {
    memberId: f.memberId,
    loanId: f.loanId,
    kind: f.kind,
    amountKes: f.amountKes,
    daysCharged: f.daysCharged ?? 0,
  });
  return id;
}

function requireFine(ctx: Ctx, id: number): FineRow {
  const fine = getFine(ctx.db, id);
  if (!fine) throw new RuleError('not_found', 'Fine not found.');
  return fine;
}

export function collectFine(ctx: Ctx, id: number, amountKes: number): void {
  assertCan(ctx.actor.role, 'fines.collect');
  tx(ctx.db, () => {
    const fine = requireFine(ctx, id);
    if (!Number.isInteger(amountKes) || amountKes < 1)
      throw new RuleError('amount_invalid', 'Enter a whole number of shillings.');
    if (amountKes > balanceOf(fine))
      throw new RuleError('amount_too_high', `Only KES ${balanceOf(fine)} is owed on this fine.`);
    run(ctx.db, 'UPDATE fines SET paid_kes = paid_kes + ? WHERE id = ?', amountKes, id);
    audit(ctx, 'fine.paid', 'fine', id, { memberId: fine.member_id, amountKes });
  });
}

/** Waives some or all of a fine. A written reason is mandatory and is stored in the audit log. */
export function waiveFine(ctx: Ctx, id: number, amountKes: number, reason: string): void {
  assertCan(ctx.actor.role, 'fines.waive');
  const why = reason.trim();
  if (why.length < 3)
    throw new RuleError('reason_required', 'A reason is required to waive a fine.');
  tx(ctx.db, () => {
    const fine = requireFine(ctx, id);
    if (!Number.isInteger(amountKes) || amountKes < 1)
      throw new RuleError('amount_invalid', 'Enter a whole number of shillings.');
    if (amountKes > balanceOf(fine))
      throw new RuleError('amount_too_high', `Only KES ${balanceOf(fine)} is owed on this fine.`);
    run(ctx.db, 'UPDATE fines SET waived_kes = waived_kes + ? WHERE id = ?', amountKes, id);
    audit(ctx, 'fine.waive', 'fine', id, {
      memberId: fine.member_id,
      amountKes,
      reason: why,
      actorRole: ctx.actor.role,
    });
  });
}

/** Admin only: clears the balance of a lost-book fine as an uncollectable loss. */
export function writeOffFine(ctx: Ctx, id: number, reason: string): void {
  assertCan(ctx.actor.role, 'fines.writeoff');
  const why = reason.trim();
  if (why.length < 3)
    throw new RuleError('reason_required', 'A reason is required to write off a fine.');
  tx(ctx.db, () => {
    const fine = requireFine(ctx, id);
    const bal = balanceOf(fine);
    if (bal < 1) throw new RuleError('nothing_owed', 'Nothing is owed on this fine.');
    run(
      ctx.db,
      'UPDATE fines SET waived_kes = waived_kes + ?, note = ? WHERE id = ?',
      bal,
      `Written off: ${why}`,
      id,
    );
    audit(ctx, 'fine.writeoff', 'fine', id, {
      memberId: fine.member_id,
      amountKes: bal,
      reason: why,
    });
  });
}
