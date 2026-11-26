import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA_V1 } from './schema.ts';

export type Db = DatabaseSync;
export type Param = SQLInputValue;

const LATEST_VERSION = 1;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version >= LATEST_VERSION) return;
  db.exec('BEGIN');
  try {
    if (row.user_version < 1) db.exec(SCHEMA_V1);
    db.exec(`PRAGMA user_version = ${LATEST_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const cache = new WeakMap<Db, Map<string, StatementSync>>();

function stmt(db: Db, sql: string): StatementSync {
  let m = cache.get(db);
  if (!m) cache.set(db, (m = new Map()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = db.prepare(sql)));
  return s;
}

/** Parameterised query helpers. Every value goes through a bound parameter, never string concatenation. */
export function all<T = Record<string, unknown>>(db: Db, sql: string, ...params: Param[]): T[] {
  // node:sqlite returns null-prototype rows; copy to plain objects so they behave like ordinary data.
  return (stmt(db, sql).all(...params) as object[]).map((r) => ({ ...r })) as T[];
}

export function get<T = Record<string, unknown>>(
  db: Db,
  sql: string,
  ...params: Param[]
): T | undefined {
  const row = stmt(db, sql).get(...params);
  return row === undefined ? undefined : ({ ...row } as T);
}

export function run(db: Db, sql: string, ...params: Param[]): { changes: number; id: number } {
  const r = stmt(db, sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}

export function scalar<T = number>(db: Db, sql: string, ...params: Param[]): T {
  const row = stmt(db, sql).get(...params) as Record<string, T>;
  return Object.values(row)[0] as T;
}

let savepointCounter = 0;

/** Runs fn inside a transaction (or a savepoint when already inside one). Rolls back on any throw. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) {
    const name = `sp_${++savepointCounter}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const out = fn();
      db.exec(`RELEASE ${name}`);
      return out;
    } catch (err) {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
      throw err;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
