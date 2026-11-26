import { all, get, run, tx, type Db } from '../db/index.ts';
import { RuleError, audit, type Ctx } from './context.ts';
import { copyByBarcode, getCopy, type Copy } from './catalogue.ts';
import { assertCan } from './permissions.ts';

export interface InventorySession {
  id: number;
  location: string;
  started_on: string;
  started_by: string;
  closed_on: string | null;
}

export type ScanOutcome =
  | { kind: 'ok'; copy: Copy; title: string }
  | { kind: 'again'; copy: Copy; title: string }
  | { kind: 'elsewhere'; copy: Copy; title: string; shelvedAt: string }
  | { kind: 'on_loan'; copy: Copy; title: string }
  | { kind: 'lost_found'; copy: Copy; title: string }
  | { kind: 'other'; copy: Copy; title: string; note: string }
  | { kind: 'unknown'; code: string };

export function listLocations(db: Db): string[] {
  return all<{ location: string }>(
    db,
    "SELECT DISTINCT location FROM copies WHERE location <> '' ORDER BY location",
  ).map((r) => r.location);
}

export function startSession(ctx: Ctx, location: string): number {
  assertCan(ctx.actor.role, 'inventory.run');
  const loc = location.trim();
  if (!loc) throw new RuleError('location_required', 'Choose the shelf you are checking.');
  const { id } = run(
    ctx.db,
    'INSERT INTO inventory_sessions(location, started_on, started_by) VALUES (?, ?, ?)',
    loc,
    ctx.today,
    ctx.actor.username,
  );
  audit(ctx, 'inventory.start', 'inventory', id, { location: loc });
  return id;
}

export function getSession(db: Db, id: number): InventorySession | undefined {
  return get<InventorySession>(db, 'SELECT * FROM inventory_sessions WHERE id = ?', id);
}

export function listSessions(db: Db, limit = 10): InventorySession[] {
  return all<InventorySession>(
    db,
    'SELECT * FROM inventory_sessions ORDER BY id DESC LIMIT ?',
    limit,
  );
}

/** Records a scanned copy against a shelf-check session and says what that scan means. */
export function scanCopyOnShelf(ctx: Ctx, sessionId: number, code: string): ScanOutcome {
  assertCan(ctx.actor.role, 'inventory.run');
  const session = getSession(ctx.db, sessionId);
  if (!session || session.closed_on)
    throw new RuleError('session_closed', 'This shelf check is closed.');
  const copy = copyByBarcode(ctx.db, code);
  if (!copy) return { kind: 'unknown', code: code.trim() };
  const title =
    get<{ title: string }>(ctx.db, 'SELECT title FROM books WHERE id = ?', copy.book_id)?.title ??
    '';
  const already = get(
    ctx.db,
    'SELECT 1 FROM inventory_scans WHERE session_id = ? AND copy_id = ?',
    sessionId,
    copy.id,
  );
  if (already) return { kind: 'again', copy, title };
  run(ctx.db, 'INSERT INTO inventory_scans(session_id, copy_id) VALUES (?, ?)', sessionId, copy.id);
  if (copy.status === 'on_loan') return { kind: 'on_loan', copy, title };
  if (copy.status === 'lost') return { kind: 'lost_found', copy, title };
  if (copy.status !== 'available')
    return { kind: 'other', copy, title, note: copy.status.replace('_', ' ') };
  if (copy.location !== session.location)
    return { kind: 'elsewhere', copy, title, shelvedAt: copy.location };
  return { kind: 'ok', copy, title };
}

export interface ShelfRow {
  id: number;
  barcode: string;
  accession_no: string;
  title: string;
  authors: string;
  location: string;
  status: string;
}

export interface ShelfReport {
  session: InventorySession;
  expected: number;
  found: number;
  missing: ShelfRow[];
  /** Scanned on this shelf but the records say they belong elsewhere, are on loan, are lost or on hold. */
  discrepancies: (ShelfRow & { issue: string })[];
}

const ROW = `c.id AS id, c.barcode AS barcode, c.accession_no AS accession_no, b.title AS title, b.authors AS authors, c.location AS location, c.status AS status`;

export function shelfReport(db: Db, sessionId: number): ShelfReport {
  const session = getSession(db, sessionId);
  if (!session) throw new RuleError('not_found', 'Shelf check not found.');
  const expected = all<{ id: number }>(
    db,
    "SELECT id FROM copies WHERE location = ? AND status = 'available'",
    session.location,
  ).length;
  const missing = all<ShelfRow>(
    db,
    `SELECT ${ROW} FROM copies c JOIN books b ON b.id = c.book_id
     WHERE c.location = ? AND c.status = 'available'
       AND c.id NOT IN (SELECT copy_id FROM inventory_scans WHERE session_id = ?)
     ORDER BY c.accession_no`,
    session.location,
    sessionId,
  );
  const scanned = all<ShelfRow>(
    db,
    `SELECT ${ROW} FROM inventory_scans s JOIN copies c ON c.id = s.copy_id JOIN books b ON b.id = c.book_id
     WHERE s.session_id = ? ORDER BY c.accession_no`,
    sessionId,
  );
  const discrepancies: ShelfReport['discrepancies'] = [];
  let found = 0;
  for (const r of scanned) {
    if (r.status === 'available' && r.location === session.location) found++;
    else if (r.status === 'on_loan')
      discrepancies.push({ ...r, issue: 'Recorded as on loan, but it is on the shelf' });
    else if (r.status === 'lost')
      discrepancies.push({ ...r, issue: 'Marked lost, but it was found' });
    else if (r.status === 'available')
      discrepancies.push({ ...r, issue: `Recorded at ${r.location || 'no location'}` });
    else discrepancies.push({ ...r, issue: `Status is ${r.status.replace('_', ' ')}` });
  }
  return { session, expected, found, missing, discrepancies };
}

export function closeSession(ctx: Ctx, sessionId: number): void {
  assertCan(ctx.actor.role, 'inventory.run');
  const s = getSession(ctx.db, sessionId);
  if (!s) throw new RuleError('not_found', 'Shelf check not found.');
  const report = shelfReport(ctx.db, sessionId);
  run(ctx.db, 'UPDATE inventory_sessions SET closed_on = ? WHERE id = ?', ctx.today, sessionId);
  audit(ctx, 'inventory.close', 'inventory', sessionId, {
    location: s.location,
    expected: report.expected,
    found: report.found,
    missing: report.missing.length,
  });
}

/** A copy found missing at a shelf check is written off the shelf. No member is charged. */
export function markCopyMissing(ctx: Ctx, copyId: number): void {
  assertCan(ctx.actor.role, 'lost.mark');
  tx(ctx.db, () => {
    const copy = getCopy(ctx.db, copyId);
    if (!copy || copy.status !== 'available')
      throw new RuleError(
        'not_available',
        'Only a copy that should be on the shelf can be marked missing.',
      );
    run(ctx.db, "UPDATE copies SET status = 'lost' WHERE id = ?", copyId);
    audit(ctx, 'copy.missing', 'copy', copyId, { barcode: copy.barcode, location: copy.location });
  });
}
