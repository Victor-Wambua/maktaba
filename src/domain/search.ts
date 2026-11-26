import { all, get, type Db } from '../db/index.ts';
import type { Book } from './catalogue.ts';
import { parseIsbn } from './isbn.ts';

export interface SearchHit extends Book {
  copies: number;
  available: number;
  rank: number;
}

export interface SearchResult {
  hits: SearchHit[];
  /** How the hits were found. "fuzzy" means a typo-tolerant fallback was needed. */
  mode: 'browse' | 'isbn' | 'fts' | 'fuzzy' | 'any-word' | 'none';
  /** The corrected query, shown to the user as "Showing results for ..." when mode is fuzzy. */
  corrected: string | null;
}

const HIT_SQL = `
  SELECT b.*,
    (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status NOT IN ('lost', 'withdrawn')) AS copies,
    (SELECT COUNT(*) FROM copies c WHERE c.book_id = b.id AND c.status = 'available') AS available`;

/** Lowercase, strip accents, keep letters and digits only. */
export function tokenize(q: string): string[] {
  return q
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
}

/** Damerau-Levenshtein distance (adjacent swaps count as one edit), bounded by `max` for speed. */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2.length = 0;
    prev2.push(...prev);
    prev = cur;
  }
  return prev[b.length] ?? max + 1;
}

const quote = (t: string) => `"${t}"`;

function runMatch(db: Db, match: string, limit: number): SearchHit[] {
  return all<SearchHit>(
    db,
    `${HIT_SQL}, bm25(books_fts, 10.0, 5.0, 2.0, 8.0) AS rank
     FROM books_fts JOIN books b ON b.id = books_fts.rowid
     WHERE books_fts MATCH ? ORDER BY rank, b.title LIMIT ?`,
    match,
    limit,
  );
}

/** Terms in the index that are close to a misspelt token, best first. */
function nearTerms(db: Db, token: string): string[] {
  const max = token.length <= 4 ? 1 : 2;
  const scored: { term: string; d: number; doc: number }[] = [];
  for (const row of all<{ term: string; doc: number }>(db, 'SELECT term, doc FROM books_vocab')) {
    if (Math.abs(row.term.length - token.length) > max) continue;
    const d = editDistance(token, row.term, max);
    if (d <= max) scored.push({ term: row.term, d, doc: row.doc });
  }
  scored.sort((x, y) => x.d - y.d || y.doc - x.doc);
  return scored.slice(0, 4).map((s) => s.term);
}

function hasTermWithPrefix(db: Db, token: string): boolean {
  return (
    get(
      db,
      'SELECT 1 FROM books_vocab WHERE term >= ? AND term < ? LIMIT 1',
      token,
      `${token}￿`,
    ) !== undefined
  );
}

/**
 * Catalogue search over title, author, subject and ISBN.
 *  1. A valid ISBN is an exact lookup.
 *  2. Otherwise every word must match (prefix match), ranked with BM25 weighted towards title and ISBN.
 *  3. If that finds nothing, misspelt words are replaced with near neighbours from the index vocabulary.
 *  4. As a last resort, any word may match.
 */
export function searchBooks(db: Db, query: string, limit = 30): SearchResult {
  const q = query.trim();
  if (!q) return { hits: browseBooks(db, limit, 0), mode: 'browse', corrected: null };

  const isbn = parseIsbn(q);
  if (isbn.ok) {
    const hit = get<SearchHit>(
      db,
      `${HIT_SQL}, 0 AS rank FROM books b WHERE b.isbn13 = ?`,
      isbn.isbn13,
    );
    return { hits: hit ? [hit] : [], mode: hit ? 'isbn' : 'none', corrected: null };
  }

  const tokens = tokenize(q);
  if (tokens.length === 0) return { hits: [], mode: 'none', corrected: null };

  const strict = tokens.map((t) => `${quote(t)}*`).join(' AND ');
  const first = runMatch(db, strict, limit);
  if (first.length > 0) return { hits: first, mode: 'fts', corrected: null };

  const fixed = tokens.map((t) => {
    if (hasTermWithPrefix(db, t)) return { original: t, options: [t] as string[], prefix: true };
    const near = nearTerms(db, t);
    return { original: t, options: near, prefix: false };
  });
  if (fixed.some((f) => f.options.length > 0 && !f.prefix)) {
    const groups = fixed
      .filter((f) => f.options.length > 0)
      .map((f) => `(${f.options.map((o) => (f.prefix ? `${quote(o)}*` : quote(o))).join(' OR ')})`);
    const fuzzy = runMatch(db, groups.join(' AND '), limit);
    if (fuzzy.length > 0) {
      const corrected = fixed
        .map((f) => (f.prefix ? f.original : (f.options[0] ?? f.original)))
        .join(' ');
      return { hits: fuzzy, mode: 'fuzzy', corrected };
    }
  }

  if (tokens.length > 1) {
    const any = runMatch(db, tokens.map((t) => `${quote(t)}*`).join(' OR '), limit);
    if (any.length > 0) return { hits: any, mode: 'any-word', corrected: null };
  }
  return { hits: [], mode: 'none', corrected: null };
}

export function browseBooks(db: Db, limit: number, offset: number): SearchHit[] {
  return all<SearchHit>(
    db,
    `${HIT_SQL}, 0 AS rank FROM books b ORDER BY b.title COLLATE NOCASE LIMIT ? OFFSET ?`,
    limit,
    offset,
  );
}
