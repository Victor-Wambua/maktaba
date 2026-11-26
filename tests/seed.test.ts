import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, scalar } from '../src/db/index.ts';
import { parseIsbn } from '../src/domain/isbn.ts';
import { all } from '../src/db/index.ts';
import { DEMO_TODAY, seedDatabase } from '../src/seed/seed.ts';

describe('synthetic seed', () => {
  const db = openDb(':memory:');
  const summary = seedDatabase(db);

  it('builds a school-sized library with three terms of activity', () => {
    assert.equal(summary.books, 500);
    assert.equal(summary.students, 300);
    assert.ok(summary.copies >= 800);
    assert.ok(summary.loans >= 1500);
    const terms = all<{ name: string; n: number }>(
      db,
      'SELECT t.name AS name, COUNT(l.id) AS n FROM terms t LEFT JOIN loans l ON l.loaned_on BETWEEN t.start_date AND t.end_date GROUP BY t.id ORDER BY t.start_date',
    );
    for (const t of terms.slice(0, 3)) assert.ok(t.n > 200, `${t.name} has activity`);
  });

  it('only contains valid ISBNs, unique barcodes, and no loans on closed days', () => {
    for (const r of all<{ isbn13: string }>(db, 'SELECT isbn13 FROM books'))
      assert.ok(parseIsbn(r.isbn13).ok);
    assert.equal(
      scalar(db, 'SELECT COUNT(*) FROM copies'),
      scalar(db, 'SELECT COUNT(DISTINCT barcode) FROM copies'),
    );
    assert.equal(
      scalar(db, "SELECT COUNT(*) FROM loans WHERE strftime('%w', loaned_on) IN ('0', '6')"),
      0,
    );
  });

  it('is internally consistent: copy statuses match loans, nothing is lent past the demo date', () => {
    assert.equal(
      scalar(
        db,
        "SELECT COUNT(*) FROM copies c WHERE c.status = 'on_loan' AND NOT EXISTS (SELECT 1 FROM loans l WHERE l.copy_id = c.id AND l.status = 'open')",
      ),
      0,
    );
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM loans WHERE loaned_on > ?', DEMO_TODAY), 0);
    assert.ok(summary.overdue > 0, 'some loans are overdue so reports have something to show');
    assert.ok(
      scalar(db, "SELECT COUNT(*) FROM reservations WHERE status = 'ready'") > 0,
      'a hold is waiting on the shelf',
    );
  });

  it('is deterministic', () => {
    const again = seedDatabase(openDb(':memory:'));
    assert.deepEqual(again, summary);
  });
});
