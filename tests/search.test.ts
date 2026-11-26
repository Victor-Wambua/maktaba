import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBook, updateBook, addCopies } from '../src/domain/catalogue.ts';
import { editDistance, searchBooks, tokenize } from '../src/domain/search.ts';
import { checkOut } from '../src/domain/circulation.ts';
import { addMember, ctxAt, testDb } from './helpers.ts';

function library() {
  const db = testDb();
  const ctx = ctxAt(db, '2026-01-12');
  const books: [string, string, string, string?][] = [
    ['The River and the Source', 'Margaret Ogola', 'Fiction; Kenya'],
    ['Weep Not, Child', 'Ngugi wa Thiong’o', 'Fiction; Kenya'],
    ['Biology Form 2', 'KLB Editors', 'Biology; Science'],
    ['Physics Made Simple', 'Wanjiru Kamau', 'Physics; Science'],
    ['Chemistry in Everyday Life', 'Achieng Otieno', 'Chemistry; Science'],
    ['A History of East Africa', 'Hassan Mwakio', 'History; Africa'],
    ['Mathematics Revision Guide', 'Peter Njoroge', 'Mathematics'],
    ['Science of Rivers', 'Lydia Chebet', 'Geography; Rivers; Science'],
    ['Cooking for Large Groups', 'Salma Abdalla', 'Food; Home science', '9780306406157'],
    ['Crème Cake Stories', 'Odile Mutua', 'Fiction'],
  ];
  for (const [title, authors, subjects, isbn] of books) {
    const id = createBook(ctx, { title, authors, subjects, isbn });
    addCopies(ctx, id, { count: 1, location: 'A1' });
  }
  return { db, ctx };
}

describe('search helpers', () => {
  it('tokenizes, lower-cases and strips accents', () =>
    assert.deepEqual(tokenize('  Crème, Cake! 2nd-ed '), ['creme', 'cake', '2nd', 'ed']));
  it('computes edit distance with transpositions', () => {
    assert.equal(editDistance('river', 'river'), 0);
    assert.equal(editDistance('river', 'rivar'), 1);
    assert.equal(editDistance('river', 'rvier'), 1);
    assert.equal(editDistance('physics', 'fizzics', 3) > 2, true);
    assert.equal(editDistance('abc', 'abcdefgh', 2), 3);
  });
});

describe('catalogue search', () => {
  it('finds by title, author, subject and ISBN', () => {
    const { db } = library();
    assert.equal(searchBooks(db, 'physics').hits[0]?.title, 'Physics Made Simple');
    assert.equal(searchBooks(db, 'ogola').hits[0]?.title, 'The River and the Source');
    assert.equal(searchBooks(db, 'geography').hits[0]?.title, 'Science of Rivers');
    const byIsbn = searchBooks(db, '978-0-306-40615-7');
    assert.equal(byIsbn.mode, 'isbn');
    assert.equal(byIsbn.hits[0]?.title, 'Cooking for Large Groups');
    assert.equal(searchBooks(db, '0306406152').hits.length, 1, 'ISBN-10 works too');
    assert.equal(searchBooks(db, '9780140449136').hits.length, 0);
  });

  it('ranks a title match above a subject match', () => {
    const { db } = library();
    const titles = searchBooks(db, 'science').hits.map((h) => h.title);
    assert.equal(titles[0], 'Science of Rivers', 'the title that starts with the word comes first');
    assert.ok(titles.includes('Physics Made Simple'));
    assert.ok(titles.indexOf('Science of Rivers') < titles.indexOf('Physics Made Simple'));
  });

  it('requires every word and matches prefixes', () => {
    const { db } = library();
    assert.equal(searchBooks(db, 'river source').hits.length, 1);
    assert.equal(searchBooks(db, 'chem every').hits[0]?.title, 'Chemistry in Everyday Life');
    const r = searchBooks(db, 'history africa');
    assert.equal(r.mode, 'fts');
  });

  it('ignores accents in both directions', () => {
    const { db } = library();
    assert.equal(searchBooks(db, 'creme').hits[0]?.title, 'Crème Cake Stories');
    assert.equal(searchBooks(db, 'crème').hits.length, 1);
  });

  it('survives typos with a fuzzy fallback and says what it corrected to', () => {
    const { db } = library();
    const r = searchBooks(db, 'phisics');
    assert.equal(r.mode, 'fuzzy');
    assert.equal(r.corrected, 'physics');
    assert.equal(r.hits[0]?.title, 'Physics Made Simple');
    assert.equal(searchBooks(db, 'chemestry').hits[0]?.title, 'Chemistry in Everyday Life');
    assert.equal(
      searchBooks(db, 'mathmatics revison').hits[0]?.title,
      'Mathematics Revision Guide',
    );
    assert.equal(searchBooks(db, 'rvier').hits.length > 0, true);
  });

  it('falls back to any-word matching, and returns nothing for gibberish', () => {
    const { db } = library();
    const r = searchBooks(db, 'physics cooking');
    assert.equal(r.mode, 'any-word');
    assert.equal(r.hits.length, 2);
    assert.equal(searchBooks(db, 'zzzzqqqq').hits.length, 0);
    assert.equal(searchBooks(db, '!!!').hits.length, 0);
  });

  it('treats FTS syntax in the query as plain text', () => {
    const { db } = library();
    assert.doesNotThrow(() => searchBooks(db, '"physics" OR (NOT * AND'));
    assert.doesNotThrow(() => searchBooks(db, "'; DROP TABLE books; --"));
  });

  it('browses alphabetically with no query', () => {
    const { db } = library();
    const r = searchBooks(db, '', 5);
    assert.equal(r.mode, 'browse');
    assert.equal(r.hits.length, 5);
    assert.equal(r.hits[0]?.title, 'A History of East Africa');
  });

  it('reports availability, and keeps the index in step with edits', () => {
    const { db, ctx } = library();
    const hit = searchBooks(db, 'physics').hits[0];
    assert.equal(hit?.copies, 1);
    assert.equal(hit?.available, 1);
    const m = addMember(ctx, 'Reader');
    const copy = db.prepare('SELECT id FROM copies WHERE book_id = ?').get(hit?.id as number) as {
      id: number;
    };
    checkOut(ctx, m, copy.id);
    assert.equal(searchBooks(db, 'physics').hits[0]?.available, 0);
    updateBook(ctx, hit?.id as number, {
      title: 'Thermodynamics Primer',
      authors: 'Wanjiru Kamau',
      subjects: 'Physics',
    });
    assert.equal(searchBooks(db, 'thermodynamics').hits.length, 1);
    assert.equal(searchBooks(db, 'made simple').hits.length, 0);
  });
});
