import { all, get, run, type Db } from '../db/index.ts';
import { DEFAULT_OPEN_WEEKDAYS, type DateSpan, type SchoolCalendar } from './calendar.ts';
import type { FinePolicy } from './fines.ts';

export interface Settings {
  schoolName: string;
  openWeekdays: number[];
  fine: FinePolicy;
  holdDays: number;
  /** Borrowing is blocked while a member owes at least this much. 0 disables the block. */
  blockFinesKes: number;
  /** When true, a member with an overdue loan cannot borrow more until it is returned. */
  blockOverdue: boolean;
  lostDefaultCostKes: number;
  neverBorrowedMonths: number;
}

export interface MemberTypeRule {
  type: 'student' | 'teacher' | 'community';
  label: string;
  maxLoans: number;
  loanDays: number;
  maxRenewals: number;
}

export function getSetting(db: Db, key: string): string | undefined {
  return get<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', key)?.value;
}

export function setSetting(db: Db, key: string, value: string): void {
  run(
    db,
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

const int = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && Number.isInteger(n) ? n : fallback;
};

export function loadSettings(db: Db): Settings {
  const rows = all<{ key: string; value: string }>(db, 'SELECT key, value FROM settings');
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const cap = int(m.get('fine_cap_kes'), 0);
  const weekdays = (m.get('open_weekdays') ?? '')
    .split(',')
    .map((s) => Number(s))
    .filter((n) => n >= 1 && n <= 7);
  return {
    schoolName: m.get('school_name') ?? 'Maktaba Library',
    openWeekdays: weekdays.length ? weekdays : DEFAULT_OPEN_WEEKDAYS,
    fine: {
      perDayKes: int(m.get('fine_per_day_kes'), 10),
      capKes: cap > 0 ? cap : null,
      graceDays: int(m.get('fine_grace_days'), 0),
    },
    holdDays: int(m.get('hold_days'), 3),
    blockFinesKes: int(m.get('block_fines_kes'), 0),
    blockOverdue: m.get('block_overdue') !== '0',
    lostDefaultCostKes: int(m.get('lost_default_cost_kes'), 800),
    neverBorrowedMonths: int(m.get('never_borrowed_months'), 6),
  };
}

export function loadCalendar(db: Db): SchoolCalendar {
  const span = (r: { name: string; start_date: string; end_date: string }): DateSpan => ({
    name: r.name,
    start: r.start_date,
    end: r.end_date,
  });
  return {
    terms: all<{ name: string; start_date: string; end_date: string }>(
      db,
      'SELECT name, start_date, end_date FROM terms ORDER BY start_date',
    ).map(span),
    closures: all<{ name: string; start_date: string; end_date: string }>(
      db,
      'SELECT name, start_date, end_date FROM closures ORDER BY start_date',
    ).map(span),
    openWeekdays: loadSettings(db).openWeekdays,
  };
}

export function loadMemberTypes(db: Db): MemberTypeRule[] {
  return all<{
    type: MemberTypeRule['type'];
    label: string;
    max_loans: number;
    loan_days: number;
    max_renewals: number;
  }>(
    db,
    `SELECT type, label, max_loans, loan_days, max_renewals FROM member_types
     ORDER BY CASE type WHEN 'student' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END`,
  ).map((r) => ({
    type: r.type,
    label: r.label,
    maxLoans: r.max_loans,
    loanDays: r.loan_days,
    maxRenewals: r.max_renewals,
  }));
}
