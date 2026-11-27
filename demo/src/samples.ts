export const DEFAULT_DATE = '2026-09-22';
/** The sample data ends on DATE_MIN and the sample school calendar on DATE_MAX. */
export const DATE_MIN = '2026-09-22';
export const DATE_MAX = '2027-04-02';
export const REPO_URL = 'https://github.com/Victor-Wambua/maktaba';

/** Dates worth visiting: each one sits next to a closure or a term edge in the sample school calendar. */
export const DATE_JUMPS: { date: string; label: string }[] = [
  { date: '2026-09-22', label: 'Tue 22 Sep, start of the sample data' },
  { date: '2026-10-06', label: 'Tue 6 Oct, a 14-day loan now falls due on a closed day' },
  { date: '2026-10-19', label: 'Mon 19 Oct, the day before Mashujaa Day' },
  { date: '2026-10-20', label: 'Tue 20 Oct, Mashujaa Day (closed)' },
  { date: '2026-10-21', label: 'Wed 21 Oct, the day after Mashujaa Day' },
  { date: '2026-10-30', label: 'Fri 30 Oct, last day of Term 3' },
  { date: '2026-11-16', label: 'Mon 16 Nov, term holiday' },
  { date: '2027-01-04', label: 'Mon 4 Jan 2027, Term 1 starts' },
];

export const SAMPLE_CARDS = ['M00005', 'M00105', 'M00286', 'M00008', 'M00310'];
export const SAMPLE_BOOKS = ['B000005', 'B000007', 'B000810', 'B000441', 'B000250', 'B999999'];

export const DEMO_USERS = [
  { username: 'librarian', label: 'Librarian' },
  { username: 'assistant', label: 'Assistant (desk only)' },
  { username: 'admin', label: 'Admin' },
] as const;
