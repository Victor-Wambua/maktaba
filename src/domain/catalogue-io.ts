import { all, tx, type Db } from '../db/index.ts';
import {
  CONDITIONS,
  addCopies,
  cleanBookInput,
  createBook,
  findBookByIsbn,
  type Condition,
} from './catalogue.ts';
import { RuleError, type Ctx } from './context.ts';
import { CsvError, parseCsv, toCsv } from './csv.ts';

export const EXPORT_HEADERS = [
  'title',
  'authors',
  'isbn',
  'publisher',
  'year',
  'subjects',
  'language',
  'copies',
  'location',
  'condition',
  'price_kes',
];

const ALIASES: Record<string, string> = {
  title: 'title',
  name: 'title',
  author: 'authors',
  authors: 'authors',
  isbn: 'isbn',
  isbn13: 'isbn',
  isbn_13: 'isbn',
  isbn10: 'isbn',
  publisher: 'publisher',
  year: 'year',
  published: 'year',
  subject: 'subjects',
  subjects: 'subjects',
  category: 'subjects',
  language: 'language',
  copies: 'copies',
  quantity: 'copies',
  qty: 'copies',
  location: 'location',
  shelf: 'location',
  condition: 'condition',
  price: 'price_kes',
  price_kes: 'price_kes',
};

export const MAX_IMPORT_ROWS = 5000;

export interface RowError {
  /** Row number as a spreadsheet shows it: the header is row 1, the first book is row 2. */
  row: number;
  field: string;
  message: string;
  value: string;
}

export interface ImportReport {
  totalRows: number;
  created: number;
  copiesAdded: number;
  failedRows: number;
  errors: RowError[];
  ignoredColumns: string[];
  committed: boolean;
}

class Rollback extends Error {}

function intField(raw: string, field: string, min: number, max: number): number | null | string {
  if (raw === '') return null;
  if (!/^\d+$/.test(raw)) return `${field} must be a whole number`;
  const n = Number(raw);
  if (n < min || n > max) return `${field} must be between ${min} and ${max}`;
  return n;
}

/**
 * Imports books (and copies) from CSV. Rows are validated one by one; bad rows are reported with their row
 * number and field, good rows are imported. With `commit: false` everything runs inside a transaction that is
 * rolled back, so the preview is exactly what the real import would do.
 */
export function importBooksCsv(ctx: Ctx, csvText: string, opts: { commit: boolean }): ImportReport {
  let rows: string[][];
  try {
    rows = parseCsv(csvText);
  } catch (err) {
    if (err instanceof CsvError)
      throw new RuleError('csv_invalid', `The file is not valid CSV: ${err.message}`);
    throw err;
  }
  if (rows.length === 0) throw new RuleError('csv_empty', 'The file is empty.');
  const header = (rows[0] as string[]).map((h) =>
    h
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_'),
  );
  const cols = header.map((h) => ALIASES[h]);
  const ignoredColumns = (rows[0] as string[])
    .filter((_, i) => cols[i] === undefined)
    .map((h) => h.trim())
    .filter(Boolean);
  if (!cols.includes('title'))
    throw new RuleError(
      'csv_no_title',
      'The first row must be a header with at least a "title" column.',
    );
  const body = rows.slice(1);
  if (body.length > MAX_IMPORT_ROWS)
    throw new RuleError('csv_too_big', `Import at most ${MAX_IMPORT_ROWS} rows at a time.`);

  const report: ImportReport = {
    totalRows: body.length,
    created: 0,
    copiesAdded: 0,
    failedRows: 0,
    errors: [],
    ignoredColumns,
    committed: opts.commit,
  };

  const attempt = () =>
    tx(ctx.db, () => {
      body.forEach((cells, idx) => {
        const rowNo = idx + 2;
        const rec: Record<string, string> = {};
        cols.forEach((c, i) => {
          if (c) rec[c] = (cells[i] ?? '').trim();
        });
        const fail = (field: string, message: string) => {
          report.errors.push({ row: rowNo, field, message, value: rec[field] ?? '' });
        };
        const before = report.errors.length;

        const year = intField(rec.year ?? '', 'year', 1400, 2100);
        const copies = intField(rec.copies ?? '', 'copies', 1, 100);
        const price = intField(rec.price_kes ?? '', 'price_kes', 0, 10_000_000);
        if (typeof year === 'string') fail('year', year);
        if (typeof copies === 'string') fail('copies', copies);
        if (typeof price === 'string') fail('price_kes', price);
        const conditionRaw = (rec.condition ?? '').toLowerCase();
        if (conditionRaw && !CONDITIONS.includes(conditionRaw as Condition))
          fail('condition', `condition must be one of ${CONDITIONS.join(', ')}`);

        let input;
        try {
          input = {
            title: rec.title ?? '',
            authors: rec.authors,
            isbn: rec.isbn,
            publisher: rec.publisher,
            subjects: rec.subjects,
            language: rec.language,
            year: typeof year === 'number' ? year : null,
          };
          cleanBookInput(input);
        } catch (err) {
          if (err instanceof RuleError) {
            const field = err.code.startsWith('isbn')
              ? 'isbn'
              : err.code.startsWith('year')
                ? 'year'
                : 'title';
            fail(field, err.message);
          } else throw err;
        }
        if (report.errors.length > before || !input) {
          report.failedRows++;
          return;
        }

        const n = typeof copies === 'number' ? copies : 1;
        const copyInput = {
          count: n,
          location: rec.location,
          condition: (conditionRaw || 'good') as Condition,
          priceKes: typeof price === 'number' ? price : null,
        };
        const clean = cleanBookInput(input);
        const existing = clean.isbn13 ? findBookByIsbn(ctx.db, clean.isbn13) : undefined;
        if (existing) {
          addCopies(ctx, existing.id, copyInput);
        } else {
          const id = createBook(ctx, input);
          addCopies(ctx, id, copyInput);
          report.created++;
        }
        report.copiesAdded += n;
      });
      if (!opts.commit) throw new Rollback();
    });

  try {
    attempt();
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return report;
}

export function errorReportCsv(report: ImportReport): string {
  return toCsv([
    ['row', 'field', 'problem', 'value'],
    ...report.errors.map((e) => [String(e.row), e.field, e.message, e.value]),
  ]);
}

export function exportCatalogueCsv(db: Db): string {
  const rows = all<{
    title: string;
    authors: string;
    isbn13: string | null;
    publisher: string;
    year: number | null;
    subjects: string;
    language: string;
    copies: number;
    location: string | null;
    condition: string | null;
    price: number | null;
  }>(
    db,
    `SELECT b.title, b.authors, b.isbn13, b.publisher, b.year, b.subjects, b.language,
            COUNT(c.id) AS copies, MIN(c.location) AS location, MIN(c.condition) AS condition, MAX(c.price_kes) AS price
     FROM books b LEFT JOIN copies c ON c.book_id = b.id AND c.status <> 'withdrawn'
     GROUP BY b.id ORDER BY b.title COLLATE NOCASE`,
  );
  return toCsv([
    EXPORT_HEADERS,
    ...rows.map((r) => [
      r.title,
      r.authors,
      r.isbn13 ?? '',
      r.publisher,
      r.year,
      r.subjects,
      r.language,
      r.copies,
      r.location ?? '',
      r.condition ?? '',
      r.price,
    ]),
  ]);
}

export function exportMembersCsv(db: Db): string {
  const rows = all<{
    member_no: string;
    name: string;
    type: string;
    class_name: string;
    status: string;
  }>(
    db,
    'SELECT member_no, name, type, class_name, status FROM members ORDER BY name COLLATE NOCASE',
  );
  return toCsv([
    ['member_no', 'name', 'type', 'class', 'status'],
    ...rows.map((r) => [r.member_no, r.name, r.type, r.class_name, r.status]),
  ]);
}
