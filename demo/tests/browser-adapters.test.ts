/**
 * The demo swaps node:sqlite and node:crypto for browser-friendly stand-ins. These tests run the repository's own
 * domain functions against both and require identical answers, so the stand-ins cannot drift from the real thing.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes as nodeRandom, scryptSync as nodeScrypt } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import init from '@sqlite.org/sqlite-wasm';
import { openDb, type Db } from '../../src/db/index.ts';
import { computeDueDate } from '../../src/domain/calendar.ts';
import {
  activityByClass,
  overdueByClass,
  popularTitles,
  termSummary,
  listTerms,
} from '../../src/domain/reports.ts';
import { searchBooks } from '../../src/domain/search.ts';
import { loadCalendar } from '../../src/domain/settings.ts';
import { seedDatabase } from '../../src/seed/seed.ts';
import {
  DUMMY_SCRYPT_HEX,
  DUMMY_SCRYPT_INPUT,
  createHash as shimHash,
  randomBytes,
  scryptSync,
} from '../src/shims/node-crypto.ts';
import '../src/shims/buffer-global.ts';
import { DatabaseSync, useSqlite } from '../src/shims/node-sqlite.ts';

const TODAY = '2026-09-22';
let real: Db;
let wasm: Db;

before(async () => {
  real = openDb(':memory:');
  seedDatabase(real, { today: TODAY });
  const dir = mkdtempSync(join(tmpdir(), 'maktaba-demo-'));
  const file = join(dir, 'copy.db');
  real.exec(`VACUUM INTO '${file}'`);
  const bytes = new Uint8Array(readFileSync(file));
  rmSync(dir, { recursive: true, force: true });
  useSqlite(await init());
  wasm = new DatabaseSync(':memory:', bytes) as unknown as Db;
  wasm.exec('PRAGMA foreign_keys = ON');
});

describe('SQLite in WebAssembly gives the same answers as node:sqlite', () => {
  it('overdue loans by class, with fines from the school calendar', () => {
    assert.deepEqual(overdueByClass(wasm, TODAY), overdueByClass(real, TODAY));
    assert.ok(overdueByClass(wasm, TODAY).length > 0);
  });

  it('full-text search, including the typo-tolerant fallback', () => {
    // BM25 scores agree to nine decimals; the engines' maths libraries differ in the last digit.
    const settle = (q: string, db: Db) => {
      const r = searchBooks(db, q);
      return { ...r, hits: r.hits.map((h) => ({ ...h, rank: Number(h.rank.toFixed(9)) })) };
    };
    for (const q of ['physics', 'phisics', 'kite', 'form 3 biology', 'zzzz']) {
      assert.deepEqual(settle(q, wasm), settle(q, real), q);
    }
    assert.ok(searchBooks(wasm, 'phisics').hits.length > 0);
  });

  it('popular titles, activity per class and the term summary', () => {
    assert.deepEqual(
      popularTitles(wasm, '2026-01-01', TODAY),
      popularTitles(real, '2026-01-01', TODAY),
    );
    assert.deepEqual(
      activityByClass(wasm, '2026-01-01', TODAY),
      activityByClass(real, '2026-01-01', TODAY),
    );
    const term = listTerms(real).at(-2);
    assert.ok(term);
    assert.deepEqual(termSummary(wasm, term, TODAY), termSummary(real, term, TODAY));
  });

  it('the school calendar rolls a due date past Mashujaa Day', () => {
    const due = computeDueDate(loadCalendar(wasm), '2026-10-06', 14);
    assert.equal(due.dueOn, '2026-10-21');
    assert.deepEqual(due, computeDueDate(loadCalendar(real), '2026-10-06', 14));
  });

  it('transactions report their state and roll back', () => {
    assert.equal((wasm as unknown as DatabaseSync).isTransaction, false);
    wasm.exec('BEGIN');
    assert.equal((wasm as unknown as DatabaseSync).isTransaction, true);
    wasm.exec("UPDATE settings SET value = 'x' WHERE key = 'school_name'");
    wasm.exec('ROLLBACK');
    assert.equal((wasm as unknown as DatabaseSync).isTransaction, false);
    assert.notEqual(
      (
        wasm.prepare("SELECT value FROM settings WHERE key = 'school_name'").get() as {
          value: string;
        }
      ).value,
      'x',
    );
  });

  it('a constraint failure surfaces as an error', () => {
    assert.throws(() =>
      wasm.exec("INSERT INTO settings(key, value) VALUES ('school_name', 'dup')"),
    );
  });
});

describe('crypto stand-ins match node:crypto', () => {
  it('sha256 hex digests', () => {
    assert.equal(
      shimHash('sha256').update('maktaba').digest('hex'),
      createHash('sha256').update('maktaba').digest('hex'),
    );
  });

  it('scrypt gives the same key as Node for the app parameters', () => {
    const salt = nodeRandom(16);
    assert.equal(
      scryptSync('maktaba-demo-librarian', salt, 32).toString('hex'),
      nodeScrypt('maktaba-demo-librarian', salt, 32).toString('hex'),
    );
  });

  it('the stored constant for the throwaway hash is what Node computes', () => {
    assert.equal(
      nodeScrypt(DUMMY_SCRYPT_INPUT, Buffer.alloc(16), 32).toString('hex'),
      DUMMY_SCRYPT_HEX,
    );
  });

  it('session tokens can be written as base64url', () => {
    const token = randomBytes(32).toString('base64url');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  });
});
