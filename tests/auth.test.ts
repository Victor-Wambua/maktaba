import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LoginThrottle,
  SESSION_HOURS,
  authenticate,
  createSession,
  createUser,
  destroySession,
  hashPassword,
  purgeExpiredSessions,
  sessionUser,
  verifyPassword,
} from '../src/domain/auth.ts';
import { RuleError } from '../src/domain/context.ts';
import {
  PermissionError,
  assertCan,
  can,
  isRole,
  ROLES,
  type Permission,
} from '../src/domain/permissions.ts';
import { run } from '../src/db/index.ts';
import { testDb } from './helpers.ts';

describe('passwords and sessions', () => {
  it('hashes with a random salt and verifies', async () => {
    const a = await hashPassword('correct horse');
    const b = await hashPassword('correct horse');
    assert.notEqual(a, b);
    assert.match(a, /^scrypt\$/);
    assert.equal(await verifyPassword('correct horse', a), true);
    assert.equal(await verifyPassword('wrong horse', a), false);
    assert.equal(await verifyPassword('x', 'garbage'), false);
  });

  it('creates users with validation and authenticates them', async () => {
    const db = testDb();
    await createUser(db, '2026-01-01', {
      username: 'wanjiku',
      displayName: 'Wanjiku',
      role: 'librarian',
      password: 'long-enough-1',
    });
    assert.equal((await authenticate(db, 'wanjiku', 'long-enough-1'))?.role, 'librarian');
    assert.equal(
      (await authenticate(db, 'WANJIKU', 'long-enough-1'))?.username,
      'wanjiku',
      'usernames are case-insensitive',
    );
    assert.equal(await authenticate(db, 'wanjiku', 'nope'), null);
    assert.equal(await authenticate(db, 'ghost', 'long-enough-1'), null);
    const bad = async (u: Partial<Parameters<typeof createUser>[2]>) => {
      try {
        await createUser(db, '2026-01-01', {
          username: 'okname',
          displayName: 'N',
          role: 'assistant',
          password: 'long-enough-1',
          ...u,
        });
      } catch (e) {
        return (e as RuleError).code;
      }
      return 'ok';
    };
    assert.equal(await bad({ username: 'a b' }), 'username_invalid');
    assert.equal(await bad({ role: 'root' }), 'role_invalid');
    assert.equal(await bad({ password: 'short' }), 'password_short');
    assert.equal(await bad({ username: 'wanjiku' }), 'username_taken');
  });

  it('does not let a deactivated user in', async () => {
    const db = testDb();
    const id = await createUser(db, '2026-01-01', {
      username: 'gone',
      displayName: 'Gone',
      role: 'assistant',
      password: 'long-enough-1',
    });
    run(db, 'UPDATE users SET active = 0 WHERE id = ?', id);
    assert.equal(await authenticate(db, 'gone', 'long-enough-1'), null);
  });

  it('issues opaque sessions that expire and can be destroyed', async () => {
    const db = testDb();
    const id = await createUser(db, '2026-01-01', {
      username: 'sess',
      displayName: 'Sess',
      role: 'admin',
      password: 'long-enough-1',
    });
    const t0 = new Date('2026-03-01T08:00:00Z');
    const token = createSession(db, id, t0);
    assert.equal(sessionUser(db, token, t0)?.username, 'sess');
    assert.equal(
      sessionUser(db, token, new Date(t0.getTime() + (SESSION_HOURS - 1) * 3_600_000))?.role,
      'admin',
    );
    assert.equal(
      sessionUser(db, token, new Date(t0.getTime() + (SESSION_HOURS + 1) * 3_600_000)),
      null,
    );
    assert.equal(sessionUser(db, 'not-a-token'), null);
    const stored = db.prepare('SELECT token_hash FROM sessions').get() as { token_hash: string };
    assert.notEqual(stored.token_hash, token, 'only a hash of the token is stored');
    purgeExpiredSessions(db, new Date(t0.getTime() + 24 * 3_600_000));
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, 0);
    const t2 = createSession(db, id, t0);
    destroySession(db, t2);
    assert.equal(sessionUser(db, t2, t0), null);
  });
});

describe('login throttle', () => {
  it('locks after repeated failures and recovers after the window', () => {
    const th = new LoginThrottle(3, 1000);
    for (let i = 0; i < 3; i++) {
      assert.equal(th.isLocked('k', 100), false);
      th.fail('k', 100 + i);
    }
    assert.equal(th.isLocked('k', 500), true);
    assert.equal(th.isLocked('other', 500), false);
    assert.equal(th.isLocked('k', 2000), false);
    th.fail('k', 2000);
    th.clear('k');
    assert.equal(th.isLocked('k', 2001), false);
  });
});

describe('role permissions', () => {
  const table: [Permission, boolean, boolean, boolean][] = [
    // permission, assistant, librarian, admin
    ['desk.use', true, true, true],
    ['catalogue.view', true, true, true],
    ['catalogue.edit', false, true, true],
    ['catalogue.import', false, true, true],
    ['members.view', true, true, true],
    ['members.edit', false, true, true],
    ['members.suspend', false, true, true],
    ['reservations.manage', true, true, true],
    ['fines.collect', true, true, true],
    ['fines.waive', false, true, true],
    ['fines.writeoff', false, false, true],
    ['lost.mark', false, true, true],
    ['reports.view', false, true, true],
    ['inventory.run', false, true, true],
    ['settings.edit', false, false, true],
    ['users.manage', false, false, true],
    ['audit.view', false, false, true],
  ];
  for (const [perm, a, l, ad] of table) {
    it(`${perm}: assistant ${a}, librarian ${l}, admin ${ad}`, () => {
      assert.equal(can('assistant', perm), a);
      assert.equal(can('librarian', perm), l);
      assert.equal(can('admin', perm), ad);
    });
  }
  it('assertCan throws a PermissionError', () => {
    assert.throws(() => assertCan('assistant', 'settings.edit'), PermissionError);
    assert.doesNotThrow(() => assertCan('admin', 'settings.edit'));
  });
  it('knows the roles', () => {
    assert.deepEqual([...ROLES].sort(), ['admin', 'assistant', 'librarian']);
    assert.equal(isRole('root'), false);
  });
});
