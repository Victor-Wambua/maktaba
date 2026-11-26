import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { get, run, type Db } from '../db/index.ts';
import { RuleError, type Actor, type Role } from './context.ts';
import { isRole } from './permissions.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const KEYLEN = 32;
export const SESSION_HOURS = 12;
export const MIN_PASSWORD = 8;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

// A throwaway hash so that unknown usernames cost the same time as a wrong password.
const DUMMY_HASH = `scrypt$${Buffer.alloc(16).toString('base64')}$${scryptSync('maktaba-dummy', Buffer.alloc(16), KEYLEN).toString('base64')}`;

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  active: number;
}

export async function createUser(
  db: Db,
  now: string,
  u: { username: string; displayName: string; role: string; password: string },
): Promise<number> {
  const username = u.username.trim();
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username))
    throw new RuleError(
      'username_invalid',
      'Usernames are 3 to 32 letters, digits, dots, dashes or underscores.',
    );
  if (!isRole(u.role)) throw new RuleError('role_invalid', 'Choose admin, librarian or assistant.');
  if (u.password.length < MIN_PASSWORD)
    throw new RuleError('password_short', `Passwords need at least ${MIN_PASSWORD} characters.`);
  if (!u.displayName.trim()) throw new RuleError('name_required', 'A display name is required.');
  if (get(db, 'SELECT 1 FROM users WHERE username = ?', username))
    throw new RuleError('username_taken', 'That username is taken.');
  const hash = await hashPassword(u.password);
  return run(
    db,
    'INSERT INTO users(username, display_name, role, password_hash, active, created_at) VALUES (?, ?, ?, ?, 1, ?)',
    username,
    u.displayName.trim(),
    u.role,
    hash,
    now,
  ).id;
}

export async function authenticate(
  db: Db,
  username: string,
  password: string,
): Promise<UserRow | null> {
  const row = get<UserRow & { password_hash: string }>(
    db,
    'SELECT id, username, display_name, role, active, password_hash FROM users WHERE username = ?',
    username.trim(),
  );
  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok || !row.active) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    active: row.active,
  };
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function createSession(db: Db, userId: number, now: Date = new Date()): string {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + SESSION_HOURS * 3_600_000);
  run(
    db,
    'INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    sha256(token),
    userId,
    now.toISOString(),
    expires.toISOString(),
  );
  return token;
}

export function sessionUser(
  db: Db,
  token: string,
  now: Date = new Date(),
): (Actor & { display_name: string }) | null {
  const row = get<UserRow & { expires_at: string }>(
    db,
    `SELECT u.id, u.username, u.display_name, u.role, u.active, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    sha256(token),
  );
  if (!row || !row.active || row.expires_at <= now.toISOString()) return null;
  return { id: row.id, username: row.username, role: row.role, display_name: row.display_name };
}

export function destroySession(db: Db, token: string): void {
  run(db, 'DELETE FROM sessions WHERE token_hash = ?', sha256(token));
}

export function purgeExpiredSessions(db: Db, now: Date = new Date()): void {
  run(db, 'DELETE FROM sessions WHERE expires_at <= ?', now.toISOString());
}

/** Slows password guessing: after `max` failures inside `windowMs` the key is locked until the window passes. */
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max = 5, windowMs = 60_000) {
    this.max = max;
    this.windowMs = windowMs;
  }

  private recent(key: string, nowMs: number): number[] {
    const list = (this.failures.get(key) ?? []).filter((t) => nowMs - t < this.windowMs);
    this.failures.set(key, list);
    return list;
  }

  isLocked(key: string, nowMs = Date.now()): boolean {
    return this.recent(key, nowMs).length >= this.max;
  }

  fail(key: string, nowMs = Date.now()): void {
    this.recent(key, nowMs).push(nowMs);
  }

  clear(key: string): void {
    this.failures.delete(key);
  }
}
