import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CsvError, guardCell, parseCsv, toCsv } from '../src/domain/csv.ts';
import {
  errorReportCsv,
  exportCatalogueCsv,
  importBooksCsv,
  EXPORT_HEADERS,
} from '../src/domain/catalogue-io.ts';
import { RuleError } from '../src/domain/context.ts';
import { all, scalar } from '../src/db/index.ts';
import { ctxAt, testDb } from './helpers.ts';

describe('CSV reader and writer', () => {
  it('parses plain, quoted, escaped and multi-line fields', () => {
    const rows = parseCsv('a,b,c\r\n1,"two, with comma","say ""hi"""\n"multi\nline",x,\n');
    assert.deepEqual(rows, [
      ['a', 'b', 'c'],
      ['1', 'two, with comma', 'say "hi"'],
      ['multi\nline', 'x', ''],
    ]);
  });
  it('strips a BOM and skips blank lines', () =>
    assert.deepEqual(parseCsv('﻿a,b\n\n1,2'), [
      ['a', 'b'],
      ['1', '2'],
    ]));
  it('handles a file without a trailing newline and CR-only endings', () =>
    assert.deepEqual(parseCsv('a,b\r1,2'), [
      ['a', 'b'],
      ['1', '2'],
    ]));
  it('reports an unterminated quote with its line number', () => {
    assert.throws(
      () => parseCsv('a,b\n1,"oops\n2,3'),
      (e: unknown) => e instanceof CsvError && e.line === 2,
    );
  });
  it('round-trips through toCsv', () => {
    const rows: string[][] = [
      ['t', 'n'],
      ['Hello, "world"', 'line\nbreak'],
    ];
    assert.deepEqual(parseCsv(toCsv(rows)), rows);
  });
  it('neutralises spreadsheet formulas on export', () => {
    assert.equal(guardCell('=HYPERLINK("http://evil")'), `'=HYPERLINK("http://evil")`);
    assert.equal(guardCell('+1'), "'+1");
    assert.equal(guardCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(guardCell('Plain'), 'Plain');
    assert.match(toCsv([['=1+1']]), /^'=1\+1/);
  });
});

describe('book import', () => {
  const header = 'title,authors,isbn,publisher,year,subjects,copies,location,condition,price_kes';

  it('imports good rows and reports bad rows with row, field and message', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const csv = [
      header,
      'Good Book,Jane Doe,978-0-306-40615-7,Pub,2001,Fiction,3,A1,good,500',
      ',No Title,,,,,,,,',
      'Bad ISBN,X,9780306406158,,,,,,,',
      'Bad Year,X,,,20x1,,,,,',
      'Too Many,X,,,,,500,,,',
      'Bad Condition,X,,,,,1,,shiny,',
      'Bad Price,X,,,,,1,,good,-5',
      'Plain Row,,,,,,,,,',
    ].join('\n');
    const r = importBooksCsv(ctx, csv, { commit: true });
    assert.equal(r.totalRows, 8);
    assert.equal(r.created, 2);
    assert.equal(r.copiesAdded, 4);
    assert.equal(r.failedRows, 6);
    const byRow = new Map(r.errors.map((e) => [e.row, e]));
    assert.equal(byRow.get(3)?.field, 'title');
    assert.equal(byRow.get(4)?.field, 'isbn');
    assert.match(byRow.get(4)?.message ?? '', /check digit/);
    assert.equal(byRow.get(5)?.field, 'year');
    assert.equal(byRow.get(6)?.field, 'copies');
    assert.equal(byRow.get(7)?.field, 'condition');
    assert.equal(byRow.get(8)?.field, 'price_kes');
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM books'), 2);
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM copies'), 4);
  });

  it('previews without changing anything', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const r = importBooksCsv(ctx, `${header}\nPreview,A,,,,,2,,,`, { commit: false });
    assert.equal(r.created, 1);
    assert.equal(r.committed, false);
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM books'), 0);
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM audit_log'), 0);
  });

  it('adds copies to an existing ISBN instead of duplicating the book', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    importBooksCsv(ctx, `${header}\nFirst,A,9780306406157,,,,1,,,`, { commit: true });
    const r = importBooksCsv(
      ctx,
      `${header}\nFirst again,A,0306406152,,,,2,,,\nSecond line same ISBN,A,9780306406157,,,,1,,,`,
      { commit: true },
    );
    assert.equal(r.created, 0);
    assert.equal(r.copiesAdded, 3);
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM books'), 1);
    assert.equal(scalar(db, 'SELECT COUNT(*) FROM copies'), 4);
  });

  it('accepts alternative column names and reports ignored columns', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    const r = importBooksCsv(
      ctx,
      'Title,Author,Quantity,Shelf,Shelf Colour\nAlt Names,Someone,2,B3,Red',
      { commit: true },
    );
    assert.equal(r.created, 1);
    assert.deepEqual(r.ignoredColumns, ['Shelf Colour']);
    assert.equal(all<{ location: string }>(db, 'SELECT location FROM copies')[0]?.location, 'B3');
  });

  it('rejects files that are unusable as a whole', () => {
    const ctx = ctxAt(testDb(), '2026-01-12');
    const code = (csv: string) => {
      try {
        importBooksCsv(ctx, csv, { commit: true });
      } catch (e) {
        return e instanceof RuleError ? e.code : 'other';
      }
      return 'ok';
    };
    assert.equal(code(''), 'csv_empty');
    assert.equal(code('author,isbn\nx,y'), 'csv_no_title');
    assert.equal(code('title\n"unclosed'), 'csv_invalid');
  });

  it('produces a CSV error report', () => {
    const ctx = ctxAt(testDb(), '2026-01-12');
    const r = importBooksCsv(ctx, `${header}\n,Nobody,,,,,,,,`, { commit: false });
    const report = parseCsv(errorReportCsv(r));
    assert.deepEqual(report[0], ['row', 'field', 'problem', 'value']);
    assert.equal(report[1]?.[0], '2');
  });

  it('exports in the same shape it imports', () => {
    const db = testDb();
    const ctx = ctxAt(db, '2026-01-12');
    importBooksCsv(
      ctx,
      `${header}\n"Comma, Title",A B,9780306406157,Pub,1999,Fiction,2,C2,fair,700\n=EVIL(),Me,,,,,1,,,`,
      { commit: true },
    );
    const out = exportCatalogueCsv(db);
    const rows = parseCsv(out);
    assert.deepEqual(rows[0], EXPORT_HEADERS);
    assert.equal(rows.length, 3);
    assert.ok(
      rows.some((r) => r[0] === "'=EVIL()"),
      'formula guarded',
    );
    const again = testDb();
    const r2 = importBooksCsv(ctxAt(again, '2026-01-12'), out, { commit: true });
    assert.equal(r2.failedRows, 0);
    assert.equal(scalar(again, 'SELECT COUNT(*) FROM copies'), 3);
  });
});
