import { addDays, diffDays, isoWeekday } from './dates.ts';

export interface DateSpan {
  name: string;
  start: string;
  end: string;
}

export interface SchoolCalendar {
  /** Term dates. The library is only "open" for lending purposes on days inside a term. */
  terms: DateSpan[];
  /** Closures inside a term: half-term, public holidays, sports days. */
  closures: DateSpan[];
  /** ISO weekdays (1 = Monday) the school is open. Defaults to Monday to Friday. */
  openWeekdays: number[];
}

export const DEFAULT_OPEN_WEEKDAYS = [1, 2, 3, 4, 5];

const inSpan = (date: string, s: DateSpan) => date >= s.start && date <= s.end;

/** A day is open when it is inside a term, on an open weekday, and not in any closure. */
export function isOpenDay(cal: SchoolCalendar, date: string): boolean {
  // With no terms configured at all we cannot know about holidays, so fall back to the weekday rule only.
  const inTerm = cal.terms.length === 0 || cal.terms.some((t) => inSpan(date, t));
  if (!inTerm) return false;
  if (!cal.openWeekdays.includes(isoWeekday(date))) return false;
  return !cal.closures.some((c) => inSpan(date, c));
}

/** Why a day is closed, for display ("Half-term", "Term 2 ends", "Weekend"). Null when open. */
export function closedReason(cal: SchoolCalendar, date: string): string | null {
  if (isOpenDay(cal, date)) return null;
  const closure = cal.closures.find((c) => inSpan(date, c));
  if (closure) return closure.name;
  if (!cal.openWeekdays.includes(isoWeekday(date))) return 'Weekend';
  return 'School holiday';
}

const SEARCH_LIMIT_DAYS = 800;

/** First open day on or after `date`, or null when the calendar has no open day in the next ~2 years. */
export function nextOpenDay(cal: SchoolCalendar, date: string): string | null {
  let d = date;
  for (let i = 0; i < SEARCH_LIMIT_DAYS; i++) {
    if (isOpenDay(cal, d)) return d;
    d = addDays(d, 1);
  }
  return null;
}

/** The n-th open day strictly after `date` (n >= 1). Null when the calendar runs out. */
export function addOpenDays(cal: SchoolCalendar, date: string, n: number): string | null {
  let d = date;
  let counted = 0;
  for (let i = 0; i < SEARCH_LIMIT_DAYS && counted < n; i++) {
    d = addDays(d, 1);
    if (isOpenDay(cal, d)) counted++;
  }
  return counted === n ? d : null;
}

/** Number of open days in the half-open interval (after, through], i.e. excluding `after`, including `through`. */
export function openDaysBetween(cal: SchoolCalendar, after: string, through: string): number {
  const span = diffDays(after, through);
  if (span <= 0) return 0;
  let count = 0;
  let d = after;
  for (let i = 0; i < span; i++) {
    d = addDays(d, 1);
    if (isOpenDay(cal, d)) count++;
  }
  return count;
}

export interface DueDate {
  dueOn: string;
  /** The date before rolling forward past closed days (equal to dueOn when nothing rolled). */
  nominal: string;
  rolled: boolean;
  /** True when the calendar had no open day to roll to, so the nominal date was used. */
  calendarGap: boolean;
}

/** Loan period in calendar days, rolled forward to the next open day when it lands on a closed one. */
export function computeDueDate(cal: SchoolCalendar, loanedOn: string, loanDays: number): DueDate {
  const nominal = addDays(loanedOn, loanDays);
  const open = nextOpenDay(cal, nominal);
  if (open === null) return { dueOn: nominal, nominal, rolled: false, calendarGap: true };
  return { dueOn: open, nominal, rolled: open !== nominal, calendarGap: false };
}

export function validateSpan(span: DateSpan): string | null {
  if (!span.name.trim()) return 'Give it a name.';
  if (span.start > span.end) return 'The start date must not be after the end date.';
  return null;
}
