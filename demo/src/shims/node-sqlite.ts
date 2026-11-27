/**
 * A small stand-in for `node:sqlite` on top of the official SQLite WebAssembly build, so the unmodified
 * `src/db/index.ts` and everything above it run in the browser. It covers only the calls Maktaba makes:
 * DatabaseSync (exec, prepare, close, isTransaction) and StatementSync (run, get, all).
 * The SQLite engine itself is real, including FTS5.
 */
import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';

type SqlParam = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

// Typed loosely on purpose: the package's own typings are large, and only a few members are used here.
interface OoDb {
  pointer: number;
  exec(sql: string): void;
  prepare(sql: string): OoStmt;
  changes(total?: boolean): number;
  close(): void;
}
interface OoStmt {
  bind(params: unknown[]): OoStmt;
  step(): boolean;
  get(target: Row): Row;
  reset(clearBindings?: boolean): OoStmt;
  finalize(): void;
}

let sqlite: Sqlite3Static | null = null;

export function useSqlite(s: Sqlite3Static): void {
  sqlite = s;
}

function lib(): Sqlite3Static {
  if (!sqlite) throw new Error('SQLite WebAssembly has not been initialised');
  return sqlite;
}

export class StatementSync {
  readonly #db: DatabaseSync;
  readonly #sql: string;
  #stmt: OoStmt | null = null;

  constructor(db: DatabaseSync, sql: string) {
    this.#db = db;
    this.#sql = sql;
    this.#prepared(); // surface SQL errors at prepare time, like node:sqlite does
  }

  #prepared(): OoStmt {
    return (this.#stmt ??= this.#db.raw.prepare(this.#sql));
  }

  #bound(params: SqlParam[]): OoStmt {
    const st = this.#prepared();
    st.reset(true);
    if (params.length > 0) st.bind(params);
    return st;
  }

  all(...params: SqlParam[]): Row[] {
    const st = this.#bound(params);
    try {
      const rows: Row[] = [];
      while (st.step()) rows.push(st.get({}));
      return rows;
    } finally {
      st.reset(true);
    }
  }

  get(...params: SqlParam[]): Row | undefined {
    const st = this.#bound(params);
    try {
      return st.step() ? st.get({}) : undefined;
    } finally {
      st.reset(true);
    }
  }

  run(...params: SqlParam[]): { changes: number; lastInsertRowid: number } {
    const st = this.#bound(params);
    try {
      while (st.step()) {
        /* drain any rows (RETURNING) so the statement completes */
      }
    } finally {
      st.reset(true);
    }
    return {
      changes: this.#db.raw.changes(),
      lastInsertRowid: Number(lib().capi.sqlite3_last_insert_rowid(this.#db.raw.pointer)),
    };
  }
}

export class DatabaseSync {
  readonly raw: OoDb;

  /** An empty in-memory database, or one restored from the bytes of a SQLite file. */
  constructor(_path: string = ':memory:', bytes?: Uint8Array) {
    const s = lib();
    this.raw = new s.oo1.DB(':memory:', 'c') as unknown as OoDb;
    if (bytes) {
      const ptr = s.wasm.allocFromTypedArray(bytes);
      const rc = s.capi.sqlite3_deserialize(
        this.raw.pointer,
        'main',
        ptr,
        bytes.length,
        bytes.length,
        s.capi.SQLITE_DESERIALIZE_FREEONCLOSE | s.capi.SQLITE_DESERIALIZE_RESIZEABLE,
      );
      if (rc !== 0) throw new Error(`Could not load the database file (SQLite code ${rc})`);
    }
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  prepare(sql: string): StatementSync {
    return new StatementSync(this, sql);
  }

  get isTransaction(): boolean {
    return lib().capi.sqlite3_get_autocommit(this.raw.pointer as never) === 0;
  }

  /** Total rows changed since the connection opened; the demo uses it to know when to save. */
  totalChanges(): number {
    return this.raw.changes(true);
  }

  /** The whole database as a SQLite file. */
  serialize(): Uint8Array {
    return lib().capi.sqlite3_js_db_export(this.raw.pointer as never);
  }

  close(): void {
    this.raw.close();
  }
}

export type SQLInputValue = SqlParam;
