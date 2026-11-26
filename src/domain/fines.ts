import { type SchoolCalendar, openDaysBetween } from './calendar.ts';

export interface FinePolicy {
  /** Shillings charged per chargeable open day. */
  perDayKes: number;
  /** Maximum overdue fine per loan. Null means no cap. */
  capKes: number | null;
  /** Open days after the due date that are forgiven before charging starts. */
  graceDays: number;
}

export interface FineResult {
  /** Open school days between the due date and the as-of date (due date itself is not counted). */
  openDaysLate: number;
  /** Open days actually charged after grace. */
  chargeableDays: number;
  amountKes: number;
  capped: boolean;
}

/**
 * Overdue fine for one loan.
 *
 * Only open school days count: weekends, term holidays and closures do not accrue a fine, so a book
 * taken home at the end of term does not come back to a bill for the whole holiday.
 */
export function computeOverdueFine(
  cal: SchoolCalendar,
  policy: FinePolicy,
  dueOn: string,
  asOf: string,
): FineResult {
  const openDaysLate = openDaysBetween(cal, dueOn, asOf);
  const chargeableDays = Math.max(0, openDaysLate - policy.graceDays);
  const raw = chargeableDays * policy.perDayKes;
  const capped = policy.capKes !== null && raw > policy.capKes;
  return {
    openDaysLate,
    chargeableDays,
    amountKes: capped ? (policy.capKes as number) : raw,
    capped,
  };
}

export function validateFinePolicy(p: FinePolicy): string | null {
  if (!Number.isInteger(p.perDayKes) || p.perDayKes < 0)
    return 'Fine per day must be a whole number of shillings.';
  if (p.capKes !== null && (!Number.isInteger(p.capKes) || p.capKes < 0))
    return 'The cap must be a whole number of shillings (or empty for no cap).';
  if (!Number.isInteger(p.graceDays) || p.graceDays < 0 || p.graceDays > 30)
    return 'Grace days must be between 0 and 30.';
  return null;
}
