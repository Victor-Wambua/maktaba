import { all, get, scalar, type Db } from '../db/index.ts';
import { addDays, monthKey } from './dates.ts';
import { decorateLoan, loadRules, type LoanView } from './circulation.ts';

export interface TermRow {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
}

export function listTerms(db: Db): TermRow[] {
  return all<TermRow>(db, 'SELECT id, name, start_date, end_date FROM terms ORDER BY start_date');
}

export function currentTerm(db: Db, today: string): TermRow | undefined {
  return (
    get<TermRow>(
      db,
      'SELECT id, name, start_date, end_date FROM terms WHERE start_date <= ? AND end_date >= ?',
      today,
      today,
    ) ??
    get<TermRow>(
      db,
      'SELECT id, name, start_date, end_date FROM terms WHERE end_date < ? ORDER BY end_date DESC LIMIT 1',
      today,
    )
  );
}

// ---- Overdue ------------------------------------------------------------------------------------------------

export interface OverdueGroup {
  className: string;
  loans: LoanView[];
  accruedKes: number;
}

const OVERDUE_SQL = `
  SELECT l.*, c.book_id AS book_id, b.title AS title, b.authors AS authors, c.barcode AS barcode, c.accession_no AS accession_no,
         m.name AS member_name, m.barcode AS member_barcode, m.class_name AS class_name, m.type AS member_type
  FROM loans l JOIN copies c ON c.id = l.copy_id JOIN books b ON b.id = c.book_id JOIN members m ON m.id = l.member_id
  WHERE l.status = 'open' AND l.due_on < ?
  ORDER BY m.class_name, m.name, l.due_on`;

export function overdueLoans(db: Db, today: string): LoanView[] {
  const rules = loadRules(db);
  return all<Omit<LoanView, 'openDaysLate' | 'accruedKes' | 'overdue'>>(db, OVERDUE_SQL, today).map(
    (l) => decorateLoan(rules, l, today),
  );
}

export function overdueByClass(db: Db, today: string): OverdueGroup[] {
  const groups = new Map<string, OverdueGroup>();
  for (const loan of overdueLoans(db, today)) {
    const key = loan.class_name || 'No class';
    const g = groups.get(key) ?? { className: key, loans: [], accruedKes: 0 };
    g.loans.push(loan);
    g.accruedKes += loan.accruedKes;
    groups.set(key, g);
  }
  // Staff and community members have no class: list them after the classes.
  return [...groups.values()].sort(
    (a, b) => Number(a.className === 'No class') - Number(b.className === 'No class'),
  );
}

// ---- Popularity and activity ---------------------------------------------------------------------------------

export interface PopularTitle {
  book_id: number;
  title: string;
  authors: string;
  loans: number;
  borrowers: number;
}

export function popularTitles(db: Db, from: string, to: string, limit = 20): PopularTitle[] {
  return all<PopularTitle>(
    db,
    `SELECT b.id AS book_id, b.title AS title, b.authors AS authors, COUNT(*) AS loans, COUNT(DISTINCT l.member_id) AS borrowers
     FROM loans l JOIN copies c ON c.id = l.copy_id JOIN books b ON b.id = c.book_id
     WHERE l.loaned_on BETWEEN ? AND ?
     GROUP BY b.id ORDER BY loans DESC, b.title LIMIT ?`,
    from,
    to,
    limit,
  );
}

export interface ClassActivity {
  className: string;
  members: number;
  loans: number;
  readers: number;
  perMember: number;
}

export function activityByClass(db: Db, from: string, to: string): ClassActivity[] {
  const rows = all<{ class_name: string; members: number; loans: number; readers: number }>(
    db,
    `SELECT m.class_name AS class_name,
            COUNT(DISTINCT m.id) AS members,
            COUNT(l.id) AS loans,
            COUNT(DISTINCT l.member_id) AS readers
     FROM members m
     LEFT JOIN loans l ON l.member_id = m.id AND l.loaned_on BETWEEN ? AND ?
     WHERE m.type = 'student' AND m.class_name <> ''
     GROUP BY m.class_name ORDER BY m.class_name`,
    from,
    to,
  );
  return rows.map((r) => ({
    className: r.class_name,
    members: r.members,
    loans: r.loans,
    readers: r.readers,
    perMember: r.members ? Math.round((r.loans / r.members) * 10) / 10 : 0,
  }));
}

export function loansByMonth(db: Db, from: string, to: string): { month: string; loans: number }[] {
  const rows = all<{ month: string; loans: number }>(
    db,
    `SELECT substr(loaned_on, 1, 7) AS month, COUNT(*) AS loans FROM loans WHERE loaned_on BETWEEN ? AND ? GROUP BY month ORDER BY month`,
    from,
    to,
  );
  return rows;
}

export interface NeverBorrowed {
  book_id: number;
  title: string;
  authors: string;
  copies: number;
  acquired_on: string;
  location: string;
}

/** Titles with copies on the shelf that nobody has ever borrowed and that have been here at least `months` months. */
export function neverBorrowed(db: Db, today: string, months: number): NeverBorrowed[] {
  const cutoff = addDays(today, -Math.round(months * 30.4));
  return all<NeverBorrowed>(
    db,
    `SELECT b.id AS book_id, b.title AS title, b.authors AS authors, COUNT(c.id) AS copies, MIN(c.acquired_on) AS acquired_on, MIN(c.location) AS location
     FROM books b JOIN copies c ON c.book_id = b.id AND c.status NOT IN ('lost', 'withdrawn')
     WHERE NOT EXISTS (SELECT 1 FROM loans l JOIN copies c2 ON c2.id = l.copy_id WHERE c2.book_id = b.id)
     GROUP BY b.id HAVING MIN(c.acquired_on) <= ?
     ORDER BY acquired_on, b.title`,
    cutoff,
  );
}

// ---- End of term ---------------------------------------------------------------------------------------------

export interface TermSummary {
  term: TermRow;
  loans: number;
  returns: number;
  borrowers: number;
  renewals: number;
  lost: number;
  stillOut: number;
  overdueAtEnd: number;
  finesAssessedKes: number;
  finesCollectedKes: number;
  finesWaivedKes: number;
  newTitles: number;
  newCopies: number;
  topTitles: PopularTitle[];
  classes: ClassActivity[];
  topReaders: { name: string; class_name: string; loans: number }[];
}

export function termSummary(db: Db, term: TermRow, today: string): TermSummary {
  const { start_date: from, end_date: to } = term;
  const asOf = to < today ? to : today;
  const sumAudit = (action: string) =>
    scalar(
      db,
      `SELECT COALESCE(SUM(json_extract(detail, '$.amountKes')), 0) FROM audit_log WHERE action = ? AND business_date BETWEEN ? AND ?`,
      action,
      from,
      to,
    );
  return {
    term,
    loans: scalar(db, 'SELECT COUNT(*) FROM loans WHERE loaned_on BETWEEN ? AND ?', from, to),
    returns: scalar(
      db,
      "SELECT COUNT(*) FROM loans WHERE status = 'returned' AND returned_on BETWEEN ? AND ?",
      from,
      to,
    ),
    borrowers: scalar(
      db,
      'SELECT COUNT(DISTINCT member_id) FROM loans WHERE loaned_on BETWEEN ? AND ?',
      from,
      to,
    ),
    renewals: scalar(
      db,
      "SELECT COUNT(*) FROM audit_log WHERE action = 'loan.renew' AND business_date BETWEEN ? AND ?",
      from,
      to,
    ),
    lost: scalar(
      db,
      "SELECT COUNT(*) FROM loans WHERE status = 'lost' AND returned_on BETWEEN ? AND ?",
      from,
      to,
    ),
    stillOut: scalar(
      db,
      'SELECT COUNT(*) FROM loans WHERE loaned_on <= ? AND (returned_on IS NULL OR returned_on > ?)',
      asOf,
      asOf,
    ),
    overdueAtEnd: scalar(
      db,
      'SELECT COUNT(*) FROM loans WHERE loaned_on <= ? AND due_on < ? AND (returned_on IS NULL OR returned_on > ?)',
      asOf,
      asOf,
      asOf,
    ),
    finesAssessedKes: scalar(
      db,
      'SELECT COALESCE(SUM(amount_kes), 0) FROM fines WHERE created_on BETWEEN ? AND ?',
      from,
      to,
    ),
    finesCollectedKes: sumAudit('fine.paid'),
    finesWaivedKes: sumAudit('fine.waive') + sumAudit('fine.writeoff'),
    newTitles: scalar(db, 'SELECT COUNT(*) FROM books WHERE created_at BETWEEN ? AND ?', from, to),
    newCopies: scalar(
      db,
      'SELECT COUNT(*) FROM copies WHERE acquired_on BETWEEN ? AND ?',
      from,
      to,
    ),
    topTitles: popularTitles(db, from, to, 10),
    classes: activityByClass(db, from, to),
    topReaders: all<{ name: string; class_name: string; loans: number }>(
      db,
      `SELECT m.name AS name, m.class_name AS class_name, COUNT(*) AS loans FROM loans l JOIN members m ON m.id = l.member_id
       WHERE l.loaned_on BETWEEN ? AND ? GROUP BY m.id ORDER BY loans DESC, m.name LIMIT 5`,
      from,
      to,
    ),
  };
}

export { monthKey };
