/** Schema version 1. Every table is plain SQLite; search uses the FTS5 extension bundled with node:sqlite. */
export const SCHEMA_V1 = `
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE terms (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date   TEXT NOT NULL,
  CHECK (start_date <= end_date)
);

CREATE TABLE closures (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date   TEXT NOT NULL,
  CHECK (start_date <= end_date)
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'librarian', 'assistant')),
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE books (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  authors     TEXT NOT NULL DEFAULT '',
  isbn13      TEXT UNIQUE,
  publisher   TEXT NOT NULL DEFAULT '',
  year        INTEGER,
  subjects    TEXT NOT NULL DEFAULT '',
  language    TEXT NOT NULL DEFAULT 'English',
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

CREATE TABLE copies (
  id           INTEGER PRIMARY KEY,
  book_id      INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  accession_no TEXT NOT NULL UNIQUE,
  barcode      TEXT NOT NULL UNIQUE,
  condition    TEXT NOT NULL DEFAULT 'good' CHECK (condition IN ('new', 'good', 'fair', 'poor')),
  location     TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'available'
               CHECK (status IN ('available', 'on_loan', 'on_hold', 'lost', 'withdrawn')),
  price_kes    INTEGER,
  acquired_on  TEXT NOT NULL
);
CREATE INDEX copies_book ON copies(book_id);
CREATE INDEX copies_location ON copies(location);

CREATE TABLE member_types (
  type         TEXT PRIMARY KEY CHECK (type IN ('student', 'teacher', 'community')),
  label        TEXT NOT NULL,
  max_loans    INTEGER NOT NULL CHECK (max_loans >= 0),
  loan_days    INTEGER NOT NULL CHECK (loan_days >= 1),
  max_renewals INTEGER NOT NULL CHECK (max_renewals >= 0)
);

CREATE TABLE members (
  id               INTEGER PRIMARY KEY,
  member_no        TEXT NOT NULL UNIQUE,
  barcode          TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  type             TEXT NOT NULL REFERENCES member_types(type),
  class_name       TEXT NOT NULL DEFAULT '',
  phone            TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  suspended_reason TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL
);
CREATE INDEX members_class ON members(class_name);

CREATE TABLE loans (
  id          INTEGER PRIMARY KEY,
  copy_id     INTEGER NOT NULL REFERENCES copies(id),
  member_id   INTEGER NOT NULL REFERENCES members(id),
  loaned_on   TEXT NOT NULL,
  due_on      TEXT NOT NULL,
  returned_on TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'returned', 'lost')),
  renewals    INTEGER NOT NULL DEFAULT 0,
  loaned_by   TEXT NOT NULL DEFAULT '',
  returned_by TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX loans_one_open_per_copy ON loans(copy_id) WHERE status = 'open';
CREATE INDEX loans_member ON loans(member_id, status);
CREATE INDEX loans_loaned_on ON loans(loaned_on);

CREATE TABLE fines (
  id           INTEGER PRIMARY KEY,
  member_id    INTEGER NOT NULL REFERENCES members(id),
  loan_id      INTEGER REFERENCES loans(id),
  kind         TEXT NOT NULL CHECK (kind IN ('overdue', 'lost')),
  amount_kes   INTEGER NOT NULL CHECK (amount_kes >= 0),
  paid_kes     INTEGER NOT NULL DEFAULT 0 CHECK (paid_kes >= 0),
  waived_kes   INTEGER NOT NULL DEFAULT 0 CHECK (waived_kes >= 0),
  days_charged INTEGER NOT NULL DEFAULT 0,
  note         TEXT NOT NULL DEFAULT '',
  created_on   TEXT NOT NULL,
  CHECK (paid_kes + waived_kes <= amount_kes)
);
CREATE INDEX fines_member ON fines(member_id);

CREATE TABLE reservations (
  id           INTEGER PRIMARY KEY,
  book_id      INTEGER NOT NULL REFERENCES books(id),
  member_id    INTEGER NOT NULL REFERENCES members(id),
  status       TEXT NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued', 'ready', 'fulfilled', 'cancelled', 'expired')),
  created_on   TEXT NOT NULL,
  created_seq  INTEGER NOT NULL,
  copy_id      INTEGER REFERENCES copies(id),
  ready_until  TEXT,
  closed_on    TEXT
);
CREATE INDEX reservations_book ON reservations(book_id, status);
CREATE INDEX reservations_member ON reservations(member_id, status);

CREATE TABLE audit_log (
  id            INTEGER PRIMARY KEY,
  at            TEXT NOT NULL,
  business_date TEXT NOT NULL,
  user_id       INTEGER,
  username      TEXT NOT NULL,
  action        TEXT NOT NULL,
  entity        TEXT NOT NULL,
  entity_id     INTEGER,
  detail        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);
CREATE INDEX audit_action ON audit_log(action);

CREATE TABLE inventory_sessions (
  id         INTEGER PRIMARY KEY,
  location   TEXT NOT NULL,
  started_on TEXT NOT NULL,
  started_by TEXT NOT NULL,
  closed_on  TEXT
);

CREATE TABLE inventory_scans (
  session_id INTEGER NOT NULL REFERENCES inventory_sessions(id) ON DELETE CASCADE,
  copy_id    INTEGER NOT NULL REFERENCES copies(id),
  PRIMARY KEY (session_id, copy_id)
);

CREATE VIRTUAL TABLE books_fts USING fts5(
  title, authors, subjects, isbn13,
  content = 'books', content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
CREATE VIRTUAL TABLE books_vocab USING fts5vocab(books_fts, 'row');

CREATE TRIGGER books_ai AFTER INSERT ON books BEGIN
  INSERT INTO books_fts(rowid, title, authors, subjects, isbn13)
  VALUES (new.id, new.title, new.authors, new.subjects, new.isbn13);
END;
CREATE TRIGGER books_ad AFTER DELETE ON books BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, authors, subjects, isbn13)
  VALUES ('delete', old.id, old.title, old.authors, old.subjects, old.isbn13);
END;
CREATE TRIGGER books_au AFTER UPDATE ON books BEGIN
  INSERT INTO books_fts(books_fts, rowid, title, authors, subjects, isbn13)
  VALUES ('delete', old.id, old.title, old.authors, old.subjects, old.isbn13);
  INSERT INTO books_fts(rowid, title, authors, subjects, isbn13)
  VALUES (new.id, new.title, new.authors, new.subjects, new.isbn13);
END;

INSERT INTO member_types(type, label, max_loans, loan_days, max_renewals) VALUES
  ('student',   'Student',          3, 14, 1),
  ('teacher',   'Teacher / staff',  6, 28, 2),
  ('community', 'Community member', 2, 14, 1);

INSERT INTO settings(key, value) VALUES
  ('school_name',          'Maktaba Library'),
  ('open_weekdays',        '1,2,3,4,5'),
  ('fine_per_day_kes',     '10'),
  ('fine_cap_kes',         '300'),
  ('fine_grace_days',      '1'),
  ('hold_days',            '3'),
  ('block_fines_kes',      '200'),
  ('block_overdue',        '1'),
  ('lost_default_cost_kes','800'),
  ('never_borrowed_months','6');
`;
