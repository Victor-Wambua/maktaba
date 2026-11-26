import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeOverdueFine, validateFinePolicy, type FinePolicy } from '../src/domain/fines.ts';
import { SAMPLE_CALENDAR as cal } from '../src/seed/sample-calendar.ts';
import { formatKes, parseKes } from '../src/domain/money.ts';

const policy: FinePolicy = { perDayKes: 10, capKes: 300, graceDays: 1 };

describe('overdue fines on the school calendar', () => {
  const cases: {
    due: string;
    back: string;
    policy?: Partial<FinePolicy>;
    late: number;
    days: number;
    kes: number;
    capped?: boolean;
    why: string;
  }[] = [
    {
      due: '2026-01-12',
      back: '2026-01-12',
      late: 0,
      days: 0,
      kes: 0,
      why: 'returned on the due date',
    },
    { due: '2026-01-12', back: '2026-01-09', late: 0, days: 0, kes: 0, why: 'returned early' },
    {
      due: '2026-01-12',
      back: '2026-01-13',
      late: 1,
      days: 0,
      kes: 0,
      why: 'one day late is inside the grace day',
    },
    {
      due: '2026-01-12',
      back: '2026-01-14',
      late: 2,
      days: 1,
      kes: 10,
      why: 'two open days late, one chargeable',
    },
    {
      due: '2026-01-12',
      back: '2026-01-23',
      late: 9,
      days: 8,
      kes: 80,
      why: 'nine open days late',
    },
    {
      due: '2026-01-16',
      back: '2026-01-19',
      late: 1,
      days: 0,
      kes: 0,
      why: 'Friday to Monday: the weekend does not count',
    },
    {
      due: '2026-01-16',
      back: '2026-01-20',
      late: 2,
      days: 1,
      kes: 10,
      why: 'Friday to Tuesday is two open days',
    },
    {
      due: '2026-02-13',
      back: '2026-02-23',
      late: 1,
      days: 0,
      kes: 0,
      why: 'half-term is not charged',
    },
    {
      due: '2026-02-13',
      back: '2026-02-24',
      late: 2,
      days: 1,
      kes: 10,
      why: 'first charged day after half-term',
    },
    {
      due: '2026-02-13',
      back: '2026-02-23',
      policy: { graceDays: 0 },
      late: 1,
      days: 1,
      kes: 10,
      why: 'no grace configured',
    },
    {
      due: '2026-05-29',
      back: '2026-06-02',
      late: 1,
      days: 0,
      kes: 0,
      why: 'Madaraka Day is not charged',
    },
    {
      due: '2026-05-29',
      back: '2026-06-03',
      late: 2,
      days: 1,
      kes: 10,
      why: 'day after Madaraka Day plus one',
    },
    {
      due: '2026-07-29',
      back: '2026-08-24',
      late: 3,
      days: 2,
      kes: 20,
      why: 'term 2 due, returned first day of term 3: August holiday is free',
    },
    {
      due: '2026-10-30',
      back: '2027-01-04',
      late: 1,
      days: 0,
      kes: 0,
      why: 'whole December holiday is free',
    },
    {
      due: '2026-10-30',
      back: '2026-12-15',
      late: 0,
      days: 0,
      kes: 0,
      why: 'returned in the holiday, nothing accrued',
    },
    {
      due: '2026-01-12',
      back: '2026-03-31',
      late: 51,
      days: 50,
      kes: 300,
      capped: true,
      why: 'capped at the maximum (51 open days, half-term excluded)',
    },
    {
      due: '2026-01-12',
      back: '2026-03-31',
      policy: { capKes: null },
      late: 51,
      days: 50,
      kes: 500,
      why: 'no cap: the full amount',
    },
    {
      due: '2026-01-12',
      back: '2026-01-23',
      policy: { perDayKes: 0 },
      late: 9,
      days: 8,
      kes: 0,
      why: 'fines switched off',
    },
    {
      due: '2026-01-12',
      back: '2026-01-23',
      policy: { capKes: 80 },
      late: 9,
      days: 8,
      kes: 80,
      why: 'cap equal to the amount is not "capped"',
    },
    {
      due: '2026-01-12',
      back: '2026-01-23',
      policy: { graceDays: 3, perDayKes: 5 },
      late: 9,
      days: 6,
      kes: 30,
      why: 'three grace days, KES 5 a day',
    },
  ];
  for (const c of cases) {
    it(`due ${c.due}, back ${c.back}: KES ${c.kes} (${c.why})`, () => {
      const f = computeOverdueFine(cal, { ...policy, ...c.policy }, c.due, c.back);
      assert.equal(f.openDaysLate, c.late);
      assert.equal(f.chargeableDays, c.days);
      assert.equal(f.amountKes, c.kes);
      assert.equal(f.capped, c.capped ?? false);
    });
  }

  it('only ever produces whole shillings', () => {
    for (let n = 0; n < 40; n++) {
      const f = computeOverdueFine(
        cal,
        { perDayKes: 7, capKes: 250, graceDays: 2 },
        '2026-01-12',
        `2026-02-${String(1 + (n % 27)).padStart(2, '0')}`,
      );
      assert.ok(Number.isInteger(f.amountKes));
    }
  });

  it('validates a policy', () => {
    assert.equal(validateFinePolicy(policy), null);
    assert.match(validateFinePolicy({ ...policy, perDayKes: -1 }) ?? '', /per day/);
    assert.match(validateFinePolicy({ ...policy, perDayKes: 2.5 }) ?? '', /whole/);
    assert.match(validateFinePolicy({ ...policy, capKes: -5 }) ?? '', /cap/);
    assert.match(validateFinePolicy({ ...policy, graceDays: 31 }) ?? '', /Grace/);
    assert.equal(validateFinePolicy({ ...policy, capKes: null }), null);
  });
});

describe('money', () => {
  it('formats integer shillings', () => {
    assert.equal(formatKes(0), 'KES 0');
    assert.equal(formatKes(1200), 'KES 1,200');
    assert.equal(formatKes(-50), '-KES 50');
  });
  it('refuses fractional amounts', () => assert.throws(() => formatKes(1.5), TypeError));
  it('parses user input', () => {
    assert.equal(parseKes('50'), 50);
    assert.equal(parseKes(' KES 1,200 '), 1200);
    assert.equal(parseKes('12.50'), null);
    assert.equal(parseKes('-5'), null);
    assert.equal(parseKes(''), null);
    assert.equal(parseKes('abc'), null);
  });
});
