import { all, get, run, scalar, tx, type Db } from '../db/index.ts';
import { addOpenDays } from './calendar.ts';
import { addDays } from './dates.ts';
import { RuleError, audit, type Ctx } from './context.ts';
import { getMember } from './members.ts';
import { loadCalendar, loadSettings } from './settings.ts';

export interface ReservationRow {
  id: number;
  book_id: number;
  member_id: number;
  status: 'queued' | 'ready' | 'fulfilled' | 'cancelled' | 'expired';
  created_on: string;
  created_seq: number;
  copy_id: number | null;
  ready_until: string | null;
  closed_on: string | null;
}

export interface ReservationView extends ReservationRow {
  title: string;
  member_name: string;
  class_name: string;
  barcode: string | null;
  position: number | null;
}

const VIEW_SQL = `
  SELECT r.*, b.title AS title, m.name AS member_name, m.class_name AS class_name, c.barcode AS barcode
  FROM reservations r
  JOIN books b ON b.id = r.book_id
  JOIN members m ON m.id = r.member_id
  LEFT JOIN copies c ON c.id = r.copy_id`;

function withPositions(db: Db, rows: Omit<ReservationView, 'position'>[]): ReservationView[] {
  return rows.map((r) => ({
    ...r,
    position:
      r.status === 'queued'
        ? scalar(
            db,
            "SELECT COUNT(*) FROM reservations WHERE book_id = ? AND status = 'queued' AND created_seq <= ?",
            r.book_id,
            r.created_seq,
          )
        : null,
  }));
}

export function listActiveReservations(db: Db): ReservationView[] {
  return withPositions(
    db,
    all<Omit<ReservationView, 'position'>>(
      db,
      `${VIEW_SQL} WHERE r.status IN ('queued', 'ready') ORDER BY r.status DESC, r.created_seq`,
    ),
  );
}

export function listMemberReservations(db: Db, memberId: number): ReservationView[] {
  return withPositions(
    db,
    all<Omit<ReservationView, 'position'>>(
      db,
      `${VIEW_SQL} WHERE r.member_id = ? AND r.status IN ('queued', 'ready') ORDER BY r.created_seq`,
      memberId,
    ),
  );
}

export function listBookReservations(db: Db, bookId: number): ReservationView[] {
  return withPositions(
    db,
    all<Omit<ReservationView, 'position'>>(
      db,
      `${VIEW_SQL} WHERE r.book_id = ? AND r.status IN ('queued', 'ready') ORDER BY r.created_seq`,
      bookId,
    ),
  );
}

/** Puts a member in the hold queue for a title. Only allowed when no copy is on the shelf right now. */
export function reserve(ctx: Ctx, bookId: number, memberId: number): number {
  return tx(ctx.db, () => {
    const book = get(ctx.db, 'SELECT id FROM books WHERE id = ?', bookId);
    if (!book) throw new RuleError('not_found', 'Book not found.');
    const member = getMember(ctx.db, memberId);
    if (!member) throw new RuleError('not_found', 'Member not found.');
    if (member.status === 'suspended')
      throw new RuleError(
        'member_suspended',
        `${member.name} is suspended and cannot reserve books.`,
      );
    const live = scalar(
      ctx.db,
      "SELECT COUNT(*) FROM copies WHERE book_id = ? AND status NOT IN ('lost', 'withdrawn')",
      bookId,
    );
    if (live === 0)
      throw new RuleError(
        'no_copies',
        'There are no copies of this book in circulation to reserve.',
      );
    const free = scalar(
      ctx.db,
      "SELECT COUNT(*) FROM copies WHERE book_id = ? AND status = 'available'",
      bookId,
    );
    if (free > 0)
      throw new RuleError('copy_available', 'A copy is on the shelf right now. Just borrow it.');
    if (
      get(
        ctx.db,
        "SELECT 1 FROM reservations WHERE book_id = ? AND member_id = ? AND status IN ('queued', 'ready')",
        bookId,
        memberId,
      )
    ) {
      throw new RuleError(
        'already_reserved',
        `${member.name} already has a reservation for this book.`,
      );
    }
    if (
      get(
        ctx.db,
        "SELECT 1 FROM loans l JOIN copies c ON c.id = l.copy_id WHERE c.book_id = ? AND l.member_id = ? AND l.status = 'open'",
        bookId,
        memberId,
      )
    ) {
      throw new RuleError(
        'already_borrowing',
        `${member.name} already has a copy of this book on loan.`,
      );
    }
    const seq = scalar(ctx.db, 'SELECT COALESCE(MAX(created_seq), 0) + 1 FROM reservations');
    const { id } = run(
      ctx.db,
      `INSERT INTO reservations(book_id, member_id, status, created_on, created_seq) VALUES (?, ?, 'queued', ?, ?)`,
      bookId,
      memberId,
      ctx.today,
      seq,
    );
    audit(ctx, 'reservation.create', 'reservation', id, { bookId, memberId });
    return id;
  });
}

/** Last day a ready hold can be collected: `hold_days` open days after the copy came back. */
export function holdDeadline(ctx: Ctx): string {
  const days = loadSettings(ctx.db).holdDays;
  return addOpenDays(loadCalendar(ctx.db), ctx.today, days) ?? addDays(ctx.today, days);
}

/** Moves free copies of a title onto the hold shelf for the people waiting, first come first served. */
export function allocateHolds(ctx: Ctx, bookId: number): ReservationRow[] {
  const made: ReservationRow[] = [];
  for (;;) {
    const copy = get<{ id: number }>(
      ctx.db,
      "SELECT id FROM copies WHERE book_id = ? AND status = 'available' ORDER BY id LIMIT 1",
      bookId,
    );
    const next = get<ReservationRow>(
      ctx.db,
      "SELECT * FROM reservations WHERE book_id = ? AND status = 'queued' ORDER BY created_seq LIMIT 1",
      bookId,
    );
    if (!copy || !next) return made;
    const until = holdDeadline(ctx);
    run(ctx.db, "UPDATE copies SET status = 'on_hold' WHERE id = ?", copy.id);
    run(
      ctx.db,
      "UPDATE reservations SET status = 'ready', copy_id = ?, ready_until = ? WHERE id = ?",
      copy.id,
      until,
      next.id,
    );
    audit(ctx, 'reservation.ready', 'reservation', next.id, {
      copyId: copy.id,
      readyUntil: until,
      memberId: next.member_id,
    });
    made.push({ ...next, status: 'ready', copy_id: copy.id, ready_until: until });
  }
}

export function cancelReservation(ctx: Ctx, id: number, reason = 'cancelled'): void {
  tx(ctx.db, () => {
    const r = get<ReservationRow>(ctx.db, 'SELECT * FROM reservations WHERE id = ?', id);
    if (!r || (r.status !== 'queued' && r.status !== 'ready'))
      throw new RuleError('not_found', 'That reservation is not active.');
    run(
      ctx.db,
      "UPDATE reservations SET status = 'cancelled', closed_on = ? WHERE id = ?",
      ctx.today,
      id,
    );
    if (r.status === 'ready' && r.copy_id) {
      run(
        ctx.db,
        "UPDATE copies SET status = 'available' WHERE id = ? AND status = 'on_hold'",
        r.copy_id,
      );
      allocateHolds(ctx, r.book_id);
    }
    audit(ctx, 'reservation.cancel', 'reservation', id, { reason });
  });
}

/** Lapses holds that were not collected in time and hands the copy to the next person in the queue. */
export function expireHolds(ctx: Ctx): number {
  return tx(ctx.db, () => {
    const due = all<ReservationRow>(
      ctx.db,
      "SELECT * FROM reservations WHERE status = 'ready' AND ready_until < ?",
      ctx.today,
    );
    for (const r of due) {
      run(
        ctx.db,
        "UPDATE reservations SET status = 'expired', closed_on = ? WHERE id = ?",
        ctx.today,
        r.id,
      );
      if (r.copy_id)
        run(
          ctx.db,
          "UPDATE copies SET status = 'available' WHERE id = ? AND status = 'on_hold'",
          r.copy_id,
        );
      audit(ctx, 'reservation.expire', 'reservation', r.id, {
        memberId: r.member_id,
        readyUntil: r.ready_until,
      });
      allocateHolds(ctx, r.book_id);
    }
    return due.length;
  });
}
