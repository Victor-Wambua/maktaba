import { run, type Db } from '../db/index.ts';
import type { DateSpan, SchoolCalendar } from '../domain/calendar.ts';
import { DEFAULT_OPEN_WEEKDAYS } from '../domain/calendar.ts';

/** An invented three-term school year. Dates follow the usual Kenyan shape but are not any real school's calendar. */
export const SAMPLE_TERMS: DateSpan[] = [
  { name: 'Term 1 2026', start: '2026-01-05', end: '2026-04-03' },
  { name: 'Term 2 2026', start: '2026-04-27', end: '2026-07-31' },
  { name: 'Term 3 2026', start: '2026-08-24', end: '2026-10-30' },
  { name: 'Term 1 2027', start: '2027-01-04', end: '2027-04-02' },
];

export const SAMPLE_CLOSURES: DateSpan[] = [
  { name: 'Half-term', start: '2026-02-16', end: '2026-02-20' },
  { name: 'Good Friday', start: '2026-04-03', end: '2026-04-03' },
  { name: 'Madaraka Day', start: '2026-06-01', end: '2026-06-01' },
  { name: 'Half-term', start: '2026-06-15', end: '2026-06-19' },
  { name: 'Mashujaa Day', start: '2026-10-20', end: '2026-10-20' },
];

export const SAMPLE_CALENDAR: SchoolCalendar = {
  terms: SAMPLE_TERMS,
  closures: SAMPLE_CLOSURES,
  openWeekdays: DEFAULT_OPEN_WEEKDAYS,
};

export function installSampleCalendar(db: Db): void {
  for (const t of SAMPLE_TERMS)
    run(
      db,
      'INSERT INTO terms(name, start_date, end_date) VALUES (?, ?, ?)',
      t.name,
      t.start,
      t.end,
    );
  for (const c of SAMPLE_CLOSURES)
    run(
      db,
      'INSERT INTO closures(name, start_date, end_date) VALUES (?, ?, ?)',
      c.name,
      c.start,
      c.end,
    );
}
