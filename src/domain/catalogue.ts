import { all, get, run, scalar, tx, type Db } from '../db/index.ts';
import { RuleError, audit, type Ctx } from './context.ts';
import { parseIsbn } from './isbn.ts';
import { allocateHolds } from './reservations.ts';

export type Condition = 'new' | 'good' | 'fair' | 'poor';
export const CONDITIONS: Condition[] = ['new', 'good', 'fair', 'poor'];
export type CopyStatus = 'available' | 'on_loan' | 'on_hold' | 'lost' | 'withdrawn';

export interface Book {
  id: number;
  title: string;
  authors: string;
  isbn13: string | null;
  publisher: string;
  year: number | null;
  subjects: string;
  language: string;
  description: string;
  created_at: string;
}

export interface Copy {
  id: number;
  book_id: number;
  accession_no: string;
  barcode: string;
  condition: Condition;
  location: string;
  status: CopyStatus;
  price_kes: number | null;
  acquired_on: string;
}

export interface BookInput {
  title: string;
  authors?: string;
  isbn?: string;
  publisher?: string;
  year?: number | null;
  subjects?: string;
  language?: string;
  description?: string;
}

export interface CopyInput {
  count?: number;
  location?: string;
  condition?: Condition;
  priceKes?: number | null;
}

export const COPY_BARCODE = /^B\d{6,}$/;

export function copyBarcode(id: number): string {
  return `B${String(id).padStart(6, '0')}`;
}

export function accessionNo(id: number): string {
  return `ACC-${String(id).padStart(5, '0')}`;
}

function clean(s: string | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

export interface CleanBook {
  title: string;
  authors: string;
  isbn13: string | null;
  publisher: string;
  year: number | null;
  subjects: string;
  language: string;
  description: string;
}

/** Validates and normalises book fields. Throws RuleError with a field-specific message. */
export function cleanBookInput(input: BookInput): CleanBook {
  const title = clean(input.title);
  if (!title) throw new RuleError('title_required', 'A title is required.');
  if (title.length > 300)
    throw new RuleError('title_long', 'The title is too long (300 characters at most).');
  let isbn13: string | null = null;
  const rawIsbn = clean(input.isbn);
  if (rawIsbn) {
    const parsed = parseIsbn(rawIsbn);
    if (!parsed.ok) throw new RuleError('isbn_invalid', parsed.reason);
    isbn13 = parsed.isbn13;
  }
  const year = input.year ?? null;
  if (year !== null && (!Number.isInteger(year) || year < 1400 || year > 2100)) {
    throw new RuleError('year_invalid', 'The year must be between 1400 and 2100.');
  }
  return {
    title,
    authors: clean(input.authors),
    isbn13,
    publisher: clean(input.publisher),
    year,
    subjects: clean(input.subjects),
    language: clean(input.language) || 'English',
    description: (input.description ?? '').trim().slice(0, 2000),
  };
}

export function findBookByIsbn(db: Db, isbn13: string): Book | undefined {
  return get<Book>(db, 'SELECT * FROM books WHERE isbn13 = ?', isbn13);
}

export function getBook(db: Db, id: number): Book | undefined {
  return get<Book>(db, 'SELECT * FROM books WHERE id = ?', id);
}

export function createBook(ctx: Ctx, input: BookInput): number {
  const b = cleanBookInput(input);
  return tx(ctx.db, () => {
    if (b.isbn13 && findBookByIsbn(ctx.db, b.isbn13)) {
      throw new RuleError(
        'duplicate_isbn',
        'A book with this ISBN is already in the catalogue. Add a copy to it instead.',
      );
    }
    const { id } = run(
      ctx.db,
      `INSERT INTO books(title, authors, isbn13, publisher, year, subjects, language, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      b.title,
      b.authors,
      b.isbn13,
      b.publisher,
      b.year,
      b.subjects,
      b.language,
      b.description,
      ctx.today,
    );
    audit(ctx, 'book.create', 'book', id, { title: b.title, isbn13: b.isbn13 });
    return id;
  });
}

export function updateBook(ctx: Ctx, id: number, input: BookInput): void {
  const b = cleanBookInput(input);
  tx(ctx.db, () => {
    if (!getBook(ctx.db, id)) throw new RuleError('not_found', 'Book not found.');
    if (b.isbn13) {
      const other = findBookByIsbn(ctx.db, b.isbn13);
      if (other && other.id !== id)
        throw new RuleError('duplicate_isbn', 'Another book already uses this ISBN.');
    }
    run(
      ctx.db,
      `UPDATE books SET title=?, authors=?, isbn13=?, publisher=?, year=?, subjects=?, language=?, description=? WHERE id=?`,
      b.title,
      b.authors,
      b.isbn13,
      b.publisher,
      b.year,
      b.subjects,
      b.language,
      b.description,
      id,
    );
    audit(ctx, 'book.update', 'book', id, { title: b.title });
  });
}

export function listCopies(db: Db, bookId: number): Copy[] {
  return all<Copy>(db, 'SELECT * FROM copies WHERE book_id = ? ORDER BY id', bookId);
}

export function getCopy(db: Db, id: number): Copy | undefined {
  return get<Copy>(db, 'SELECT * FROM copies WHERE id = ?', id);
}

export function copyByBarcode(db: Db, barcode: string): Copy | undefined {
  return get<Copy>(db, 'SELECT * FROM copies WHERE barcode = ?', barcode.trim().toUpperCase());
}

/** Adds physical copies, each with its own accession number and barcode. Returns the new copy ids. */
export function addCopies(ctx: Ctx, bookId: number, input: CopyInput = {}): number[] {
  const count = input.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 100)
    throw new RuleError('count_invalid', 'Add between 1 and 100 copies at a time.');
  const condition = input.condition ?? 'new';
  if (!CONDITIONS.includes(condition))
    throw new RuleError('condition_invalid', 'Unknown condition.');
  const price = input.priceKes ?? null;
  if (price !== null && (!Number.isInteger(price) || price < 0))
    throw new RuleError('price_invalid', 'Price must be a whole number of shillings.');
  return tx(ctx.db, () => {
    if (!getBook(ctx.db, bookId)) throw new RuleError('not_found', 'Book not found.');
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      const next = scalar(ctx.db, 'SELECT COALESCE(MAX(id), 0) + 1 FROM copies');
      const { id } = run(
        ctx.db,
        `INSERT INTO copies(id, book_id, accession_no, barcode, condition, location, status, price_kes, acquired_on)
         VALUES (?, ?, ?, ?, ?, ?, 'available', ?, ?)`,
        next,
        bookId,
        accessionNo(next),
        copyBarcode(next),
        condition,
        clean(input.location),
        price,
        ctx.today,
      );
      ids.push(id);
      audit(ctx, 'copy.add', 'copy', id, { bookId, barcode: copyBarcode(id) });
    }
    // A new copy may be exactly what someone in the hold queue is waiting for.
    allocateHolds(ctx, bookId);
    return ids;
  });
}

export function updateCopy(
  ctx: Ctx,
  id: number,
  patch: { condition?: Condition; location?: string },
): void {
  const copy = getCopy(ctx.db, id);
  if (!copy) throw new RuleError('not_found', 'Copy not found.');
  if (patch.condition && !CONDITIONS.includes(patch.condition))
    throw new RuleError('condition_invalid', 'Unknown condition.');
  run(
    ctx.db,
    'UPDATE copies SET condition = ?, location = ? WHERE id = ?',
    patch.condition ?? copy.condition,
    patch.location === undefined ? copy.location : clean(patch.location),
    id,
  );
  audit(ctx, 'copy.update', 'copy', id, patch);
}

/** Removes a copy from circulation (damaged beyond use, donated away). It cannot be on loan. */
export function withdrawCopy(ctx: Ctx, id: number, reason: string): void {
  const copy = getCopy(ctx.db, id);
  if (!copy) throw new RuleError('not_found', 'Copy not found.');
  if (copy.status === 'on_loan')
    throw new RuleError('copy_on_loan', 'Return the copy before withdrawing it.');
  if (copy.status === 'on_hold')
    throw new RuleError('copy_on_hold', 'Cancel the reservation that is holding this copy first.');
  if (!reason.trim())
    throw new RuleError('reason_required', 'Say why the copy is being withdrawn.');
  run(ctx.db, "UPDATE copies SET status = 'withdrawn' WHERE id = ?", id);
  audit(ctx, 'copy.withdraw', 'copy', id, { reason: reason.trim() });
}

export interface BookAvailability {
  copies: number;
  available: number;
}

export function availability(db: Db, bookId: number): BookAvailability {
  const r = get<{ copies: number; available: number }>(
    db,
    `SELECT COUNT(*) AS copies, COALESCE(SUM(status = 'available'), 0) AS available
     FROM copies WHERE book_id = ? AND status NOT IN ('lost', 'withdrawn')`,
    bookId,
  );
  return { copies: r?.copies ?? 0, available: r?.available ?? 0 };
}
