import { openDb, type Db } from '../src/db/index.ts';
import { addCopies, createBook, type BookInput, type CopyInput } from '../src/domain/catalogue.ts';
import type { Actor, Ctx, Role } from '../src/domain/context.ts';
import { createMember, type MemberType } from '../src/domain/members.ts';
import { installSampleCalendar } from '../src/seed/sample-calendar.ts';

export function testDb(): Db {
  const db = openDb(':memory:');
  installSampleCalendar(db);
  return db;
}

export function actorOf(role: Role = 'librarian', username = `test-${role}`): Actor {
  return { id: null, username, role };
}

/** A context pinned to a business date, at 09:00 that day. */
export function ctxAt(db: Db, today: string, role: Role = 'librarian'): Ctx {
  return { db, today, now: `${today}T09:00:00.000Z`, actor: actorOf(role) };
}

export function addBook(
  ctx: Ctx,
  title: string,
  copies = 1,
  extra: Partial<BookInput & CopyInput> = {},
): { bookId: number; copyIds: number[] } {
  const bookId = createBook(ctx, {
    title,
    authors: extra.authors,
    isbn: extra.isbn,
    subjects: extra.subjects,
    publisher: extra.publisher,
    year: extra.year,
  });
  const copyIds = addCopies(ctx, bookId, {
    count: copies,
    location: extra.location ?? 'A1',
    priceKes: extra.priceKes,
    condition: extra.condition,
  });
  return { bookId, copyIds };
}

export function addMember(
  ctx: Ctx,
  name: string,
  type: MemberType = 'student',
  className = 'Form 1 East',
): number {
  return createMember(ctx, { name, type, className });
}
