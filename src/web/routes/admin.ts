import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { all, get, run } from '../../db/index.ts';
import { createUser, hashPassword, MIN_PASSWORD } from '../../domain/auth.ts';
import { closedReason, computeDueDate, validateSpan } from '../../domain/calendar.ts';
import { RuleError, audit } from '../../domain/context.ts';
import { addDays, formatDate, isIsoDate } from '../../domain/dates.ts';
import { computeOverdueFine, validateFinePolicy } from '../../domain/fines.ts';
import { ROLES } from '../../domain/permissions.ts';
import { loadCalendar, loadMemberTypes, loadSettings, setSetting } from '../../domain/settings.ts';
import { field, selectField } from '../components.ts';
import { asBody, id, int, str } from '../forms.ts';
import { html, join, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { pageHead } from '../layout.ts';

const WEEKDAYS: [number, string][] = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [7, 'Sun'],
];

export function registerAdminRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  const guard = { preHandler: app.guard('settings.edit') };
  const flash = (reply: FastifyReply, kind: 'ok' | 'warn' | 'error' | 'info', msg: string) =>
    app.flash(reply, kind, msg);

  const tabs = (active: string): Safe => {
    const items: [string, string, string][] = [
      ['general', '/settings', 'Fines and rules'],
      ['types', '/settings/types', 'Member types'],
      ['calendar', '/settings/calendar', 'School calendar'],
      ['users', '/settings/users', 'Users'],
      ['audit', '/audit', 'Audit log'],
    ];
    return html`<nav class="tabs no-print" aria-label="Admin">
      ${join(items.map(([k, href, label]) => html`<a href="${href}" ${k === active ? 'aria-current="page"' : ''}>${label}</a>`))}
    </nav>`;
  };
  const wrap = (
    req: FastifyRequest,
    reply: FastifyReply,
    title: string,
    active: string,
    body: Safe,
    status = 200,
  ) =>
    app.view(req, reply, {
      title,
      active: 'admin',
      status,
      body: html`${pageHead(title)}${tabs(active)}${body}`,
    });

  // ---- General -----------------------------------------------------------------------------------------------
  const generalForm = (error?: string): Safe => {
    const s = loadSettings(db);
    return html`${
        error
          ? html`<div class="notice error" role="alert">
              ${icons.alert}
              <div>${error}</div>
            </div>`
          : ''
      }
      <form method="post" action="/settings" class="card" data-once>
        <h2>Library</h2>
        <div class="form-grid">
          ${field('Library or school name', 'school_name', { value: s.schoolName, required: true })}
        </div>
        <h2 class="mt4">Fines</h2>
        <div class="form-grid">
          ${field('Fine per open school day (KES)', 'fine_per_day', { type: 'number', value: s.fine.perDayKes, min: 0, inputmode: 'numeric' })}
          ${field('Maximum fine per loan (KES)', 'fine_cap', { type: 'number', value: s.fine.capKes ?? 0, min: 0, inputmode: 'numeric', hint: '0 means no maximum.' })}
          ${field('Grace days', 'grace_days', { type: 'number', value: s.fine.graceDays, min: 0, max: 30, hint: 'Open school days after the due date that are forgiven.' })}
          ${field('Block borrowing when a member owes (KES)', 'block_fines', { type: 'number', value: s.blockFinesKes, min: 0, hint: '0 never blocks.' })}
          ${field('Default replacement cost (KES)', 'lost_cost', { type: 'number', value: s.lostDefaultCostKes, min: 0, hint: 'Charged for a lost book that has no price recorded.' })}
        </div>
        <div class="field">
          <label
            ><input
              type="checkbox"
              name="block_overdue"
              value="1"
              ${s.blockOverdue ? 'checked' : ''}
            />
            A member with an overdue book cannot borrow another</label
          >
        </div>
        <h2 class="mt4">Holds and reports</h2>
        <div class="form-grid">
          ${field('Hold shelf: open days to collect', 'hold_days', { type: 'number', value: s.holdDays, min: 1, max: 30 })}
          ${field('Never-borrowed report: months on the shelf', 'never_months', { type: 'number', value: s.neverBorrowedMonths, min: 1, max: 120 })}
        </div>
        <fieldset class="field">
          <legend class="label">
            School days (the library lends and charges fines on these days)
          </legend>
          ${join(WEEKDAYS.map(([n, label]) => html`<label class="inline-check"><input type="checkbox" name="weekday" value="${n}" ${s.openWeekdays.includes(n) ? 'checked' : ''} /> ${label}</label> `))}
        </fieldset>
        <button class="btn lg" type="submit">Save settings</button>
      </form>`;
  };

  app.get('/settings', guard, async (req, reply) =>
    wrap(req, reply, 'Settings', 'general', generalForm()),
  );

  app.post('/settings', guard, async (req, reply) => {
    const b = asBody(req.body);
    const cap = int(b, 'fine_cap') ?? 0;
    const policy = {
      perDayKes: int(b, 'fine_per_day') ?? -1,
      capKes: cap > 0 ? cap : null,
      graceDays: int(b, 'grace_days') ?? -1,
    };
    const err = validateFinePolicy(policy);
    const weekdays = (Array.isArray(b.weekday) ? b.weekday : b.weekday ? [b.weekday] : [])
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
    const holds = int(b, 'hold_days') ?? 0;
    const never = int(b, 'never_months') ?? 0;
    const name = str(b, 'school_name', 80);
    const problem =
      err ??
      (!name
        ? 'Give the library a name.'
        : weekdays.length === 0
          ? 'Choose at least one school day.'
          : holds < 1 || holds > 30
            ? 'Hold days must be between 1 and 30.'
            : never < 1 || never > 120
              ? 'Never-borrowed months must be between 1 and 120.'
              : (int(b, 'block_fines') ?? -1) < 0 || (int(b, 'lost_cost') ?? -1) < 0
                ? 'Amounts must be whole shillings, zero or more.'
                : null);
    if (problem) return wrap(req, reply, 'Settings', 'general', generalForm(problem), 422);
    const ctx = req.ctx();
    const before = loadSettings(db);
    setSetting(db, 'school_name', name);
    setSetting(db, 'fine_per_day_kes', String(policy.perDayKes));
    setSetting(db, 'fine_cap_kes', String(cap));
    setSetting(db, 'fine_grace_days', String(policy.graceDays));
    setSetting(db, 'block_fines_kes', String(int(b, 'block_fines')));
    setSetting(db, 'lost_default_cost_kes', String(int(b, 'lost_cost')));
    setSetting(db, 'block_overdue', b.block_overdue === '1' ? '1' : '0');
    setSetting(db, 'hold_days', String(holds));
    setSetting(db, 'never_borrowed_months', String(never));
    setSetting(db, 'open_weekdays', [...new Set(weekdays)].sort().join(','));
    audit(ctx, 'settings.update', 'settings', null, {
      before: { fine: before.fine, holdDays: before.holdDays, blockFinesKes: before.blockFinesKes },
      after: { fine: policy, holdDays: holds, blockFinesKes: int(b, 'block_fines') },
    });
    flash(reply, 'ok', 'Settings saved. New fine rules apply to books returned from now on.');
    return reply.redirect('/settings');
  });

  // ---- Member types -------------------------------------------------------------------------------------------
  app.get('/settings/types', guard, async (req, reply) => {
    const types = loadMemberTypes(db);
    return wrap(
      req,
      reply,
      'Borrowing limits',
      'types',
      html`<form method="post" action="/settings/types" class="card" data-once>
        <p>
          How many books each kind of member may hold, for how long, and how often they may renew.
        </p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Member type</th>
                <th>Books at a time</th>
                <th>Loan days</th>
                <th>Renewals</th>
              </tr>
            </thead>
            <tbody>
              ${join(
                types.map(
                  (t) =>
                    html`<tr>
                      <td><strong>${t.label}</strong></td>
                      <td>
                        <label class="sr-only" for="ml-${t.type}">Books for ${t.label}</label
                        ><input
                          id="ml-${t.type}"
                          name="max_${t.type}"
                          type="number"
                          min="0"
                          max="50"
                          value="${t.maxLoans}"
                        />
                      </td>
                      <td>
                        <label class="sr-only" for="ld-${t.type}">Loan days for ${t.label}</label
                        ><input
                          id="ld-${t.type}"
                          name="days_${t.type}"
                          type="number"
                          min="1"
                          max="120"
                          value="${t.loanDays}"
                        />
                      </td>
                      <td>
                        <label class="sr-only" for="mr-${t.type}">Renewals for ${t.label}</label
                        ><input
                          id="mr-${t.type}"
                          name="renew_${t.type}"
                          type="number"
                          min="0"
                          max="10"
                          value="${t.maxRenewals}"
                        />
                      </td>
                    </tr>`,
                ),
              )}
            </tbody>
          </table>
        </div>
        <button class="btn lg mt3" type="submit">Save limits</button>
      </form>`,
    );
  });

  app.post('/settings/types', guard, async (req, reply) => {
    const b = asBody(req.body);
    for (const t of loadMemberTypes(db)) {
      const max = int(b, `max_${t.type}`);
      const days = int(b, `days_${t.type}`);
      const renew = int(b, `renew_${t.type}`);
      if (
        max === null ||
        days === null ||
        renew === null ||
        max < 0 ||
        max > 50 ||
        days < 1 ||
        days > 120 ||
        renew < 0 ||
        renew > 10
      ) {
        flash(
          reply,
          'error',
          `Check the numbers for ${t.label}: books 0-50, loan days 1-120, renewals 0-10.`,
        );
        return reply.redirect('/settings/types');
      }
      run(
        db,
        'UPDATE member_types SET max_loans = ?, loan_days = ?, max_renewals = ? WHERE type = ?',
        max,
        days,
        renew,
        t.type,
      );
    }
    audit(req.ctx(), 'settings.types', 'settings', null, { types: loadMemberTypes(db) });
    flash(reply, 'ok', 'Borrowing limits saved.');
    return reply.redirect('/settings/types');
  });

  // ---- Calendar -------------------------------------------------------------------------------------------------
  app.get('/settings/calendar', guard, async (req, reply) => {
    const cal = loadCalendar(db);
    const settings = loadSettings(db);
    const terms = all<{ id: number; name: string; start_date: string; end_date: string }>(
      db,
      'SELECT * FROM terms ORDER BY start_date',
    );
    const closures = all<{ id: number; name: string; start_date: string; end_date: string }>(
      db,
      'SELECT * FROM closures ORDER BY start_date',
    );
    const q = asBody(req.query);
    const testDate = isIsoDate(str(q, 'date', 10)) ? str(q, 'date', 10) : req.ctx().today;
    const days = Math.min(120, Math.max(1, int(q, 'days') ?? 14));
    const due = computeDueDate(cal, testDate, days);
    const late = addDays(due.dueOn, 5);
    const fine = computeOverdueFine(cal, settings.fine, due.dueOn, late);
    const spanRow =
      (kind: 'terms' | 'closures') =>
      (r: { id: number; name: string; start_date: string; end_date: string }) =>
        html`<tr>
          <td>${r.name}</td>
          <td class="num">${formatDate(r.start_date)}</td>
          <td class="num">${formatDate(r.end_date)}</td>
          <td class="right">
            <form
              class="plain"
              method="post"
              action="/settings/calendar/${kind}/${r.id}/delete"
              data-once
            >
              <button class="btn danger sm" type="submit">Remove</button>
            </form>
          </td>
        </tr>`;
    const addForm = (kind: 'terms' | 'closures', label: string) =>
      html`<form
        method="post"
        action="/settings/calendar/${kind}"
        class="inline-form mt3"
        data-once
      >
        <div class="field">
          <label for="${kind}-n">Name</label
          ><input
            id="${kind}-n"
            name="name"
            required
            placeholder="${kind === 'terms' ? 'Term 1 2027' : 'Half-term'}"
          />
        </div>
        <div class="field">
          <label for="${kind}-s">First day</label
          ><input id="${kind}-s" name="start" type="date" required />
        </div>
        <div class="field">
          <label for="${kind}-e">Last day</label
          ><input id="${kind}-e" name="end" type="date" required />
        </div>
        <button class="btn secondary" type="submit">${icons.plus} ${label}</button>
      </form>`;
    return wrap(
      req,
      reply,
      'School calendar',
      'calendar',
      html` <p>
          Maktaba only counts <strong>open school days</strong>: inside a term, on a school weekday,
          and not in a closure. A loan that would fall due on a closed day moves to the next open
          day, and overdue fines accrue only on open days.
        </p>
        <div class="grid cols-2">
          <section class="card">
            <h2>Terms</h2>
            ${
              terms.length
                ? html`<div class="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>First day</th>
                          <th>Last day</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        ${join(terms.map(spanRow('terms')))}
                      </tbody>
                    </table>
                  </div>`
                : html`<p class="muted">
                    No terms yet. Until you add some, every Monday to Friday counts as open.
                  </p>`
            }${addForm('terms', 'Add term')}
          </section>
          <section class="card">
            <h2>Closures inside terms</h2>
            <p class="hint">
              Half-term, public holidays, sports days: any weekday the school is shut during a term.
            </p>
            ${
              closures.length
                ? html`<div class="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>First day</th>
                          <th>Last day</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        ${join(closures.map(spanRow('closures')))}
                      </tbody>
                    </table>
                  </div>`
                : html`<p class="muted">None.</p>`
            }${addForm('closures', 'Add closure')}
          </section>
        </div>
        <section class="card mt4">
          <h2>Try it</h2>
          <form method="get" action="/settings/calendar" class="inline-form">
            <div class="field">
              <label for="d">Book lent on</label
              ><input id="d" name="date" type="date" value="${testDate}" />
            </div>
            <div class="field">
              <label for="n">Loan days</label
              ><input id="n" name="days" type="number" min="1" max="120" value="${days}" />
            </div>
            <button class="btn secondary" type="submit">Check the due date</button>
          </form>
          <p class="mt3">
            Lent on <strong>${formatDate(testDate)}</strong> for ${days} days: due
            <strong>${formatDate(due.dueOn)}</strong>.
            ${due.rolled ? html`It would have fallen on ${formatDate(due.nominal)} (${closedReason(cal, due.nominal)}), so it moved to the next open day.` : due.calendarGap ? html`<span class="pill warn">The calendar has no open day after this. Add the next term.</span>` : 'No closed day in the way.'}
          </p>
          <p>
            If it came back 5 calendar days after the due date (${formatDate(late)}):
            <strong>${fine.openDaysLate} open day${fine.openDaysLate === 1 ? '' : 's'} late</strong
            >, fine <strong>KES ${fine.amountKes}</strong>.
          </p>
        </section>`,
    );
  });

  const addSpan = (kind: 'terms' | 'closures') =>
    app.post(`/settings/calendar/${kind}`, guard, async (req, reply) => {
      const b = asBody(req.body);
      const span = { name: str(b, 'name', 80), start: str(b, 'start', 10), end: str(b, 'end', 10) };
      const problem =
        !isIsoDate(span.start) || !isIsoDate(span.end) ? 'Enter both dates.' : validateSpan(span);
      if (problem) flash(reply, 'error', problem);
      else {
        const overlap =
          kind === 'terms' &&
          get(
            db,
            'SELECT 1 FROM terms WHERE start_date <= ? AND end_date >= ?',
            span.end,
            span.start,
          );
        if (overlap) flash(reply, 'error', 'That overlaps a term that already exists.');
        else {
          const r = run(
            db,
            `INSERT INTO ${kind}(name, start_date, end_date) VALUES (?, ?, ?)`,
            span.name,
            span.start,
            span.end,
          );
          audit(req.ctx(), `calendar.${kind}.add`, kind, r.id, span);
          flash(reply, 'ok', 'Added.');
        }
      }
      return reply.redirect('/settings/calendar');
    });
  addSpan('terms');
  addSpan('closures');

  const deleteSpan = (kind: 'terms' | 'closures') =>
    app.post(`/settings/calendar/${kind}/:id/delete`, guard, async (req, reply) => {
      const sid = id((req.params as Record<string, string>).id) ?? 0;
      run(db, `DELETE FROM ${kind} WHERE id = ?`, sid);
      audit(req.ctx(), `calendar.${kind}.remove`, kind, sid, {});
      flash(reply, 'ok', 'Removed. Existing due dates are not changed.');
      return reply.redirect('/settings/calendar');
    });
  deleteSpan('terms');
  deleteSpan('closures');

  // ---- Users -------------------------------------------------------------------------------------------------------
  app.get('/settings/users', { preHandler: app.guard('users.manage') }, async (req, reply) => {
    const users = all<{
      id: number;
      username: string;
      display_name: string;
      role: string;
      active: number;
    }>(db, 'SELECT id, username, display_name, role, active FROM users ORDER BY username');
    return wrap(
      req,
      reply,
      'Users',
      'users',
      html`<section class="card">
          <h2>Staff accounts</h2>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${join(
                  users.map(
                    (u) =>
                      html`<tr>
                        <td>${u.display_name}</td>
                        <td class="mono">${u.username}</td>
                        <td>${u.role}</td>
                        <td>
                          ${u.active ? html`<span class="pill ok">Active</span>` : html`<span class="pill">Disabled</span>`}
                        </td>
                        <td class="right">
                          <details>
                            <summary>Manage</summary>
                            ${u.id !== req.user!.id ? html`<form class="plain" method="post" action="/settings/users/${u.id}/${u.active ? 'disable' : 'enable'}"><button class="btn secondary sm mt3" type="submit">${u.active ? 'Disable' : 'Enable'}</button></form>` : ''}
                            <form
                              method="post"
                              action="/settings/users/${u.id}/password"
                              class="inline-form mt3"
                              data-once
                            >
                              <div class="field">
                                <label for="pw-${u.id}">New password</label
                                ><input
                                  id="pw-${u.id}"
                                  name="password"
                                  type="password"
                                  minlength="${MIN_PASSWORD}"
                                  autocomplete="new-password"
                                  required
                                />
                              </div>
                              <button class="btn secondary sm" type="submit">Set password</button>
                            </form>
                          </details>
                        </td>
                      </tr>`,
                  ),
                )}
              </tbody>
            </table>
          </div>
        </section>
        <section class="card mt4">
          <h2>Add a user</h2>
          <form method="post" action="/settings/users" data-once>
            <div class="form-grid">
              ${field('Display name', 'display_name', { required: true })}${field('Username', 'username', { required: true, autocomplete: 'off', hint: 'Letters, digits, dots and dashes.' })}
              ${selectField(
                'Role',
                'role',
                ROLES.map((r): [string, string] => [
                  r,
                  r === 'assistant'
                    ? 'assistant (desk only)'
                    : r === 'librarian'
                      ? 'librarian (catalogue, members, reports)'
                      : 'admin (everything)',
                ]),
                'assistant',
              )}
              ${field('Password', 'password', { type: 'password', required: true, autocomplete: 'new-password', hint: `At least ${MIN_PASSWORD} characters.` })}
            </div>
            <button class="btn lg" type="submit">Create user</button>
          </form>
        </section>`,
    );
  });

  app.post('/settings/users', { preHandler: app.guard('users.manage') }, async (req, reply) => {
    const b = asBody(req.body);
    try {
      const uid = await createUser(db, req.ctx().now, {
        username: str(b, 'username', 40),
        displayName: str(b, 'display_name', 80),
        role: str(b, 'role'),
        password: str(b, 'password', 200),
      });
      audit(req.ctx(), 'user.create', 'user', uid, {
        username: str(b, 'username', 40),
        role: str(b, 'role'),
      });
      flash(reply, 'ok', 'User created.');
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      flash(reply, 'error', err.message);
    }
    return reply.redirect('/settings/users');
  });

  for (const action of ['enable', 'disable'] as const) {
    app.post(
      `/settings/users/:id/${action}`,
      { preHandler: app.guard('users.manage') },
      async (req, reply) => {
        const uid = id((req.params as Record<string, string>).id) ?? 0;
        if (uid === req.user!.id) flash(reply, 'error', 'You cannot disable your own account.');
        else {
          run(db, 'UPDATE users SET active = ? WHERE id = ?', action === 'enable' ? 1 : 0, uid);
          if (action === 'disable') run(db, 'DELETE FROM sessions WHERE user_id = ?', uid);
          audit(req.ctx(), `user.${action}`, 'user', uid, {});
          flash(
            reply,
            'ok',
            action === 'enable' ? 'User enabled.' : 'User disabled and signed out.',
          );
        }
        return reply.redirect('/settings/users');
      },
    );
  }

  app.post(
    '/settings/users/:id/password',
    { preHandler: app.guard('users.manage') },
    async (req, reply) => {
      const uid = id((req.params as Record<string, string>).id) ?? 0;
      const pw = str(asBody(req.body), 'password', 200);
      if (pw.length < MIN_PASSWORD)
        flash(reply, 'error', `Passwords need at least ${MIN_PASSWORD} characters.`);
      else {
        run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(pw), uid);
        run(db, 'DELETE FROM sessions WHERE user_id = ? AND user_id <> ?', uid, req.user!.id);
        audit(req.ctx(), 'user.password', 'user', uid, {});
        flash(reply, 'ok', 'Password changed.');
      }
      return reply.redirect('/settings/users');
    },
  );

  // ---- Audit log -------------------------------------------------------------------------------------------------------
  app.get('/audit', { preHandler: app.guard('audit.view') }, async (req, reply) => {
    const q = asBody(req.query);
    const action = str(q, 'action', 40);
    const offset = Math.max(0, int(q, 'offset') ?? 0);
    const kinds = all<{ action: string }>(
      db,
      'SELECT DISTINCT action FROM audit_log ORDER BY action',
    ).map((r) => r.action);
    const rows = all<{
      id: number;
      at: string;
      business_date: string;
      username: string;
      action: string;
      entity: string;
      entity_id: number | null;
      detail: string;
    }>(
      db,
      `SELECT * FROM audit_log WHERE (? = '' OR action = ?) ORDER BY id DESC LIMIT 101 OFFSET ?`,
      action,
      action,
      offset,
    );
    const more = rows.length > 100;
    return wrap(
      req,
      reply,
      'Audit log',
      'audit',
      html`<form method="get" action="/audit" class="inline-form card">
          ${selectField('Show', 'action', [['', 'Everything'], ...kinds.map((k): [string, string] => [k, k])], action)}<button
            class="btn secondary"
            type="submit"
          >
            Filter
          </button>
        </form>
        <section class="card mt4">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Record</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                ${join(
                  rows.slice(0, 100).map(
                    (r) =>
                      html`<tr>
                        <td class="num">${r.at.slice(0, 16).replace('T', ' ')}</td>
                        <td>${r.username}</td>
                        <td class="mono">${r.action}</td>
                        <td class="muted">${r.entity} #${r.entity_id ?? ''}</td>
                        <td class="mono audit-detail">${r.detail}</td>
                      </tr>`,
                  ),
                )}
              </tbody>
            </table>
          </div>
          <p class="actions mt3">
            ${offset > 0 ? html`<a class="btn secondary sm" href="/audit?action=${action}&offset=${Math.max(0, offset - 100)}">Newer</a>` : ''}${more ? html`<a class="btn secondary sm" href="/audit?action=${action}&offset=${offset + 100}">Older</a>` : ''}
          </p>
        </section>`,
    );
  });
}
