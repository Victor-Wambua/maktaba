import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  addOpenDays,
  closedReason,
  computeDueDate,
  isOpenDay,
  nextOpenDay,
  openDaysBetween,
  type SchoolCalendar,
} from '../src/domain/calendar.ts';
import {
  addDays,
  diffDays,
  formatDate,
  isIsoDate,
  isoWeekday,
  nairobiToday,
} from '../src/domain/dates.ts';
import { SAMPLE_CALENDAR as cal } from '../src/seed/sample-calendar.ts';

describe('date helpers', () => {
  it('adds days across month and year boundaries', () => {
    assert.equal(addDays('2026-12-30', 3), '2027-01-02');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  });
  it('computes differences and weekdays', () => {
    assert.equal(diffDays('2026-01-05', '2026-01-19'), 14);
    assert.equal(diffDays('2026-01-19', '2026-01-05'), -14);
    assert.equal(isoWeekday('2026-01-05'), 1);
    assert.equal(isoWeekday('2026-01-11'), 7);
  });
  it('validates and formats dates', () => {
    assert.ok(isIsoDate('2026-02-28'));
    assert.ok(!isIsoDate('2026-02-30'));
    assert.ok(!isIsoDate('26-02-01'));
    assert.equal(formatDate('2026-10-03'), 'Sat 3 Oct 2026');
    assert.throws(() => addDays('nonsense', 1), RangeError);
  });
  it('gives Nairobi time as UTC+3', () => {
    assert.equal(nairobiToday(new Date('2026-05-01T22:30:00Z')), '2026-05-02');
    assert.equal(nairobiToday(new Date('2026-05-01T20:30:00Z')), '2026-05-01');
  });
});

describe('isOpenDay', () => {
  const cases: [string, boolean, string][] = [
    ['2026-01-05', true, 'first day of term 1'],
    ['2026-01-04', false, 'Sunday before term'],
    ['2026-01-10', false, 'Saturday in term'],
    ['2026-02-16', false, 'half-term Monday'],
    ['2026-02-20', false, 'half-term Friday'],
    ['2026-02-23', true, 'Monday after half-term'],
    ['2026-04-03', false, 'last day of term 1 is Good Friday'],
    ['2026-04-02', true, 'Thursday before Good Friday'],
    ['2026-04-15', false, 'April holiday weekday'],
    ['2026-06-01', false, 'Madaraka Day'],
    ['2026-06-02', true, 'day after Madaraka Day'],
    ['2026-07-31', true, 'last day of term 2'],
    ['2026-08-03', false, 'August holiday weekday'],
    ['2026-10-20', false, 'Mashujaa Day'],
    ['2026-12-01', false, 'December holiday'],
  ];
  for (const [date, open, label] of cases) {
    it(`${date} is ${open ? 'open' : 'closed'} (${label})`, () =>
      assert.equal(isOpenDay(cal, date), open));
  }

  it('reports why a day is closed', () => {
    assert.equal(closedReason(cal, '2026-02-17'), 'Half-term');
    assert.equal(closedReason(cal, '2026-03-14'), 'Weekend');
    assert.equal(closedReason(cal, '2026-05-05'), null);
    assert.equal(closedReason(cal, '2026-09-30'), null);
    assert.equal(closedReason(cal, '2026-11-26'), 'School holiday');
  });

  it('supports a six-day school week', () => {
    const six: SchoolCalendar = { ...cal, openWeekdays: [1, 2, 3, 4, 5, 6] };
    assert.equal(isOpenDay(six, '2026-01-10'), true);
    assert.equal(isOpenDay(six, '2026-01-11'), false);
  });

  it('falls back to Monday to Friday when no terms are configured', () => {
    const empty: SchoolCalendar = { terms: [], closures: [], openWeekdays: [1, 2, 3, 4, 5] };
    assert.equal(isOpenDay(empty, '2026-12-01'), true);
    assert.equal(isOpenDay(empty, '2026-12-05'), false);
  });
});

describe('nextOpenDay / addOpenDays / openDaysBetween', () => {
  it('rolls a Saturday to Monday', () =>
    assert.equal(nextOpenDay(cal, '2026-01-10'), '2026-01-12'));
  it('keeps an open day', () => assert.equal(nextOpenDay(cal, '2026-01-12'), '2026-01-12'));
  it('rolls from the holidays to the first day of the next term', () =>
    assert.equal(nextOpenDay(cal, '2026-04-08'), '2026-04-27'));
  it('returns null when the calendar has nothing further', () =>
    assert.equal(nextOpenDay(cal, '2027-06-01'), null));
  it('counts open days across half-term', () =>
    assert.equal(addOpenDays(cal, '2026-02-13', 1), '2026-02-23'));
  it('counts three open days across a weekend', () =>
    assert.equal(addOpenDays(cal, '2026-01-15', 3), '2026-01-20'));
  it('gives null when open days run out', () =>
    assert.equal(addOpenDays(cal, '2027-03-30', 400), null));

  const between: [string, string, number, string][] = [
    ['2026-01-12', '2026-01-12', 0, 'same day'],
    ['2026-01-13', '2026-01-12', 0, 'backwards'],
    ['2026-01-12', '2026-01-13', 1, 'next day'],
    ['2026-01-16', '2026-01-19', 1, 'Friday to Monday skips the weekend'],
    ['2026-01-12', '2026-01-23', 9, 'two working weeks less the starting Monday'],
    ['2026-02-13', '2026-02-23', 1, 'half-term is skipped'],
    ['2026-07-29', '2026-08-24', 3, 'term 2 end to term 3 start'],
    ['2026-10-30', '2027-01-04', 1, 'only the first day of the next term'],
  ];
  for (const [a, b, n, label] of between) {
    it(`openDaysBetween(${a}, ${b}) = ${n} (${label})`, () =>
      assert.equal(openDaysBetween(cal, a, b), n));
  }
});

describe('computeDueDate', () => {
  const cases: { loaned: string; days: number; due: string; rolled: boolean; why: string }[] = [
    {
      loaned: '2026-01-12',
      days: 14,
      due: '2026-01-26',
      rolled: false,
      why: 'ordinary Monday to Monday',
    },
    { loaned: '2026-01-14', days: 14, due: '2026-01-28', rolled: false, why: 'mid-week' },
    {
      loaned: '2026-01-30',
      days: 14,
      due: '2026-02-13',
      rolled: false,
      why: 'Friday just before half-term',
    },
    {
      loaned: '2026-02-02',
      days: 14,
      due: '2026-02-23',
      rolled: true,
      why: 'lands on half-term Monday, rolls to the Monday after',
    },
    { loaned: '2026-02-04', days: 14, due: '2026-02-23', rolled: true, why: 'lands mid half-term' },
    {
      loaned: '2026-03-20',
      days: 14,
      due: '2026-04-27',
      rolled: true,
      why: 'lands on Good Friday, rolls over the whole April holiday',
    },
    {
      loaned: '2026-03-25',
      days: 14,
      due: '2026-04-27',
      rolled: true,
      why: 'lands in the April holiday',
    },
    {
      loaned: '2026-05-18',
      days: 14,
      due: '2026-06-02',
      rolled: true,
      why: 'lands on Madaraka Day',
    },
    { loaned: '2026-05-12', days: 4, due: '2026-05-18', rolled: true, why: 'lands on a Saturday' },
    {
      loaned: '2026-07-29',
      days: 7,
      due: '2026-08-24',
      rolled: true,
      why: 'term 2 loan due in the August holiday',
    },
    {
      loaned: '2026-10-19',
      days: 1,
      due: '2026-10-21',
      rolled: true,
      why: 'lands on Mashujaa Day',
    },
    {
      loaned: '2026-10-23',
      days: 14,
      due: '2027-01-04',
      rolled: true,
      why: 'term 3 loan due in the long December holiday',
    },
    {
      loaned: '2026-09-07',
      days: 28,
      due: '2026-10-05',
      rolled: false,
      why: 'teacher loan, 28 days',
    },
  ];
  for (const c of cases) {
    it(`${c.loaned} + ${c.days}d -> ${c.due} (${c.why})`, () => {
      const d = computeDueDate(cal, c.loaned, c.days);
      assert.equal(d.dueOn, c.due);
      assert.equal(d.rolled, c.rolled);
      assert.equal(d.calendarGap, false);
      if (c.rolled) assert.equal(d.nominal, addDays(c.loaned, c.days));
    });
  }

  it('keeps the nominal date and flags a gap when the calendar has no open day left', () => {
    const d = computeDueDate(cal, '2027-04-01', 14);
    assert.equal(d.dueOn, '2027-04-15');
    assert.equal(d.calendarGap, true);
    assert.equal(d.rolled, false);
  });

  it('works with no terms configured (weekday rule only)', () => {
    const empty: SchoolCalendar = { terms: [], closures: [], openWeekdays: [1, 2, 3, 4, 5] };
    assert.equal(computeDueDate(empty, '2026-12-04', 1).dueOn, '2026-12-07');
  });
});
