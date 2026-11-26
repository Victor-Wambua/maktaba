import type { FastifyInstance, FastifyReply } from 'fastify';
import { all } from '../../db/index.ts';
import {
  loadRules,
  markLost,
  openLoansForMember,
  memberLoanHistory,
  renewLoan,
  returnCopy,
} from '../../domain/circulation.ts';
import { RuleError } from '../../domain/context.ts';
import { formatDate, formatShort } from '../../domain/dates.ts';
import { balanceOf, listMemberFines, outstandingKes } from '../../domain/ledger.ts';
import {
  MEMBER_TYPES,
  createMember,
  getMember,
  listClasses,
  reinstateMember,
  searchMembers,
  suspendMember,
  updateMember,
  type Member,
  type MemberType,
} from '../../domain/members.ts';
import { can } from '../../domain/permissions.ts';
import { qrSvg } from '../../domain/qr.ts';
import { listMemberReservations } from '../../domain/reservations.ts';
import { loadMemberTypes, loadSettings } from '../../domain/settings.ts';
import { exportMembersCsv } from '../../domain/catalogue-io.ts';
import { field, selectField } from '../components.ts';
import { asBody, id, str, type Body } from '../forms.ts';
import { html, join, raw, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { emptyState, pageHead } from '../layout.ts';

export function registerMemberRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  const flash = (reply: FastifyReply, kind: 'ok' | 'warn' | 'error' | 'info', msg: string) =>
    app.flash(reply, kind, msg);

  const typeLabel = (t: string) => loadMemberTypes(db).find((x) => x.type === t)?.label ?? t;

  function listBody(q: string, cls: string): Safe {
    const base = q
      ? searchMembers(db, q, 100)
      : all<Member>(db, 'SELECT * FROM members ORDER BY name COLLATE NOCASE LIMIT 100');
    const rows = cls ? base.filter((m) => m.class_name === cls) : base;
    const owing = new Map(
      all<{ member_id: number; owed: number }>(
        db,
        'SELECT member_id, SUM(amount_kes - paid_kes - waived_kes) AS owed FROM fines GROUP BY member_id',
      ).map((r) => [r.member_id, r.owed]),
    );
    return rows.length === 0
      ? html`<div id="results">
          ${emptyState('users', q || cls ? 'No members match.' : 'No members yet.', html`<a class="btn" href="/members/new">Add a member</a>`)}
        </div>`
      : html`<div id="results">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Class</th>
                  <th>Type</th>
                  <th>Number</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${join(
                  rows.map(
                    (m) =>
                      html`<tr>
                        <td>
                          <a href="/members/${m.id}"><strong>${m.name}</strong></a>
                        </td>
                        <td>${m.class_name || '-'}</td>
                        <td>${typeLabel(m.type)}</td>
                        <td class="mono">${m.member_no}</td>
                        <td>
                          ${m.status === 'suspended' ? html`<span class="pill bad">Suspended</span>` : html`<span class="pill ok">Active</span>`}
                          ${(owing.get(m.id) ?? 0) > 0 ? html`<span class="pill warn">owes KES ${owing.get(m.id)}</span>` : ''}
                        </td>
                      </tr>`,
                  ),
                )}
              </tbody>
            </table>
          </div>
          ${rows.length === 100 ? html`<p class="muted">Showing the first 100. Search to narrow down.</p>` : ''}
        </div>`;
  }

  app.get('/members', { preHandler: app.guard('members.view') }, async (req, reply) => {
    const q = str(asBody(req.query), 'q', 80);
    const cls = str(asBody(req.query), 'class', 60);
    const fragment = listBody(q, cls);
    if (req.headers['hx-request'] && req.headers['hx-target'] === 'results')
      return reply.type('text/html; charset=utf-8').send(fragment.value);
    const canEdit = can(req.user!.role, 'members.edit');
    const body = html`${pageHead('Members', { actions: canEdit ? html`<a class="btn" href="/members/new">${icons.plus} Add a member</a><a class="btn secondary" href="/members/cards">${icons.print} Print cards</a><a class="btn secondary" href="/members/export.csv">${icons.download} Export CSV</a>` : html`` })}
      <form method="get" action="/members" role="search" class="card">
        <div class="inline-form">
          <div class="field grow">
            <label for="q">Name, number or class</label>
            <input
              id="q"
              name="q"
              type="search"
              value="${q}"
              autocomplete="off"
              autofocus
              hx-get="/members"
              hx-trigger="input changed delay:250ms, search"
              hx-target="#results"
              hx-swap="outerHTML"
              hx-push-url="true"
              hx-include="#class"
            />
          </div>
          ${selectField('Class', 'class', [['', 'All classes'], ...listClasses(db).map((c): [string, string] => [c, c])], cls)}
          <button class="btn" type="submit">${icons.search} Search</button>
        </div>
      </form>
      <div class="mt4">${fragment}</div>`;
    return app.view(req, reply, { title: 'Members', active: 'members', body });
  });

  app.get('/members/export.csv', { preHandler: app.guard('members.edit') }, async (_req, reply) => {
    return reply
      .header('Content-Disposition', 'attachment; filename="maktaba-members.csv"')
      .type('text/csv; charset=utf-8')
      .send(exportMembersCsv(db));
  });

  const memberForm = (action: string, m: Partial<Member>, error?: string, values?: Body): Safe => {
    const v = (k: string, d: unknown = '') =>
      values && k in values ? String(values[k]) : String(d ?? '');
    return html`${
        error
          ? html`<div class="notice error" role="alert">
              ${icons.alert}
              <div>${error}</div>
            </div>`
          : ''
      }
      <form class="card" method="post" action="${action}" data-once>
        <div class="form-grid">
          ${field('Full name', 'name', { value: v('name', m.name), required: true, autofocus: true, autocomplete: 'off' })}
          ${selectField(
            'Type',
            'type',
            MEMBER_TYPES.map((t): [string, string] => [t, typeLabel(t)]),
            v('type', m.type ?? 'student'),
          )}
          ${field('Class / form', 'class', { value: v('class', m.class_name), hint: 'For example "Form 2 East". Leave empty for staff and community members.' })}
          ${field('Admission or member number', 'member_no', { value: v('member_no', m.member_no), hint: 'Optional. Left empty, the card number is used.' })}
          ${field('Phone (optional)', 'phone', { value: v('phone', m.phone), type: 'text', inputmode: 'tel' })}
        </div>
        <div class="actions mt3">
          <button class="btn lg" type="submit">Save</button
          ><a class="btn ghost lg" href="${m.id ? `/members/${m.id}` : '/members'}">Cancel</a>
        </div>
      </form>`;
  };
  const memberInput = (b: Body) => ({
    name: str(b, 'name', 120),
    type: str(b, 'type') as MemberType,
    className: str(b, 'class', 60),
    memberNo: str(b, 'member_no', 40),
    phone: str(b, 'phone', 20),
  });

  app.get('/members/new', { preHandler: app.guard('members.edit') }, async (req, reply) =>
    app.view(req, reply, {
      title: 'Add a member',
      active: 'members',
      body: html`${pageHead('Add a member', { crumbs: html`<a href="/members">Members</a>` })}${memberForm('/members/new', {})}`,
    }),
  );
  app.post('/members/new', { preHandler: app.guard('members.edit') }, async (req, reply) => {
    const b = asBody(req.body);
    try {
      const mid = createMember(req.ctx(), memberInput(b));
      flash(reply, 'ok', 'Member added. Print their card from the members page.');
      return reply.redirect(`/members/${mid}`);
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      return app.view(req, reply, {
        title: 'Add a member',
        active: 'members',
        status: 422,
        body: html`${pageHead('Add a member')}${memberForm('/members/new', {}, err.message, b)}`,
      });
    }
  });

  // ---- Printable cards ---------------------------------------------------------------------------------
  app.get('/members/cards', { preHandler: app.guard('members.view') }, async (req, reply) => {
    const cls = str(asBody(req.query), 'class', 60);
    const only = id(str(asBody(req.query), 'member', 12));
    const school = loadSettings(db).schoolName;
    const members = only
      ? [getMember(db, only)].filter((m): m is Member => !!m)
      : all<Member>(
          db,
          `SELECT * FROM members WHERE status = 'active' AND (? = '' OR class_name = ?) ORDER BY class_name, name LIMIT 200`,
          cls,
          cls,
        );
    const body = html`${pageHead('Member cards', { actions: html`<button class="btn" type="button" data-print>${icons.print} Print</button>` })}
      <form method="get" action="/members/cards" class="card no-print inline-form">
        ${selectField('Class', 'class', [['', 'Everyone (first 200)'], ...listClasses(db).map((c): [string, string] => [c, c])], cls)}
        <button class="btn secondary" type="submit">Show</button>
        <p class="hint">
          Print on card stock or plain paper, cut along the borders. Each QR code holds the card
          number the desk scanner reads.
        </p>
      </form>
      <div class="cards-sheet mt4">
        ${join(
          members.map(
            (m) =>
              html`<div class="id-card">
                <div>
                  <div class="school">${school}</div>
                  <div class="name">${m.name}</div>
                  <div class="meta">
                    ${typeLabel(m.type)}${m.class_name ? ` · ${m.class_name}` : ''}
                  </div>
                  <div class="code">${m.barcode}</div>
                </div>
                <div class="qr-box">${raw(qrSvg(m.barcode, `Card ${m.barcode}`))}</div>
              </div>`,
          ),
        )}
      </div>`;
    return app.view(req, reply, { title: 'Member cards', active: 'members', body });
  });

  // ---- Member page ----------------------------------------------------------------------------------------
  app.get('/members/:id', { preHandler: app.guard('members.view') }, async (req, reply) => {
    const mid = id((req.params as Record<string, string>).id);
    const m = mid ? getMember(db, mid) : undefined;
    if (!m)
      return app.view(req, reply, {
        title: 'Not found',
        status: 404,
        body: html`<h1>Member not found</h1>
          <p><a href="/members">Back to members</a></p>`,
      });
    const role = req.user!.role;
    const ctx = req.ctx();
    const rules = loadRules(db);
    const rule = rules.types.get(m.type);
    const loans = openLoansForMember(db, m.id, ctx.today, rules);
    const fines = listMemberFines(db, m.id);
    const owed = outstandingKes(db, m.id);
    const res = listMemberReservations(db, m.id);
    const history = memberLoanHistory(db, m.id, 15);
    const canEdit = can(role, 'members.edit');
    const finesBlock = fines.length
      ? html`<div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>For</th>
                <th class="num">Amount</th>
                <th class="num">Paid</th>
                <th class="num">Waived</th>
                <th class="num">Owed</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${join(
                fines.map((f) => {
                  const bal = balanceOf(f);
                  return html`<tr>
                    <td>
                      ${f.kind === 'lost' ? 'Lost: ' : 'Overdue: '}${f.title ?? ''}
                      <div class="muted">
                        ${f.created_on}${f.days_charged ? ` · ${f.days_charged} chargeable open days` : ''}${f.note ? ` · ${f.note}` : ''}
                      </div>
                    </td>
                    <td class="num">${f.amount_kes}</td>
                    <td class="num">${f.paid_kes}</td>
                    <td class="num">${f.waived_kes}</td>
                    <td class="num"><strong>${bal}</strong></td>
                    <td class="right">
                      ${
                        bal > 0 && can(role, 'fines.collect')
                          ? html`<details>
                              <summary>Collect or waive</summary>
                              <form
                                method="post"
                                action="/fines/${f.id}/pay"
                                class="inline-form mt3"
                                data-once
                              >
                                <input type="hidden" name="return" value="/members/${m.id}" />
                                <div class="field">
                                  <label for="pay-${f.id}">Cash received (KES)</label
                                  ><input
                                    id="pay-${f.id}"
                                    name="amount"
                                    type="number"
                                    min="1"
                                    max="${bal}"
                                    value="${bal}"
                                    inputmode="numeric"
                                    required
                                  />
                                </div>
                                <button class="btn sm" type="submit">Record payment</button>
                              </form>
                              ${
                                can(role, 'fines.waive')
                                  ? html`<form
                                      method="post"
                                      action="/fines/${f.id}/waive"
                                      class="mt3"
                                      data-once
                                    >
                                      <input type="hidden" name="return" value="/members/${m.id}" />
                                      <div class="inline-form">
                                        <div class="field">
                                          <label for="wa-${f.id}">Waive (KES)</label
                                          ><input
                                            id="wa-${f.id}"
                                            name="amount"
                                            type="number"
                                            min="1"
                                            max="${bal}"
                                            value="${bal}"
                                            inputmode="numeric"
                                            required
                                          />
                                        </div>
                                        <div class="field">
                                          <label for="wr-${f.id}"
                                            >Reason (kept in the audit log)</label
                                          ><input
                                            id="wr-${f.id}"
                                            name="reason"
                                            required
                                            minlength="3"
                                          />
                                        </div>
                                        <button class="btn secondary sm" type="submit">
                                          Waive
                                        </button>
                                      </div>
                                    </form>`
                                  : ''
                              }
                              ${
                                f.kind === 'lost' && can(role, 'fines.writeoff')
                                  ? html`<form
                                      method="post"
                                      action="/fines/${f.id}/writeoff"
                                      class="inline-form mt3"
                                      data-once
                                    >
                                      <input type="hidden" name="return" value="/members/${m.id}" />
                                      <div class="field">
                                        <label for="wo-${f.id}">Write off (admin): reason</label
                                        ><input
                                          id="wo-${f.id}"
                                          name="reason"
                                          required
                                          minlength="3"
                                        />
                                      </div>
                                      <button class="btn danger sm" type="submit">
                                        Write off KES ${bal}
                                      </button>
                                    </form>`
                                  : ''
                              }
                            </details>`
                          : ''
                      }
                    </td>
                  </tr>`;
                }),
              )}
            </tbody>
          </table>
        </div>`
      : html`<p class="muted">No fines on record.</p>`;

    const body = html` ${pageHead(m.name, {
        crumbs: html`<a href="/members">Members</a>`,
        actions: html`${canEdit ? html`<a class="btn secondary" href="/members/${m.id}/edit">Edit</a>` : ''}<a
            class="btn secondary"
            href="/members/cards?member=${m.id}"
            >${icons.print} Card</a
          >`,
      })}
      <div class="grid cols-2">
        <section class="card">
          <dl class="kv">
            <dt>Type</dt>
            <dd>${typeLabel(m.type)}</dd>
            <dt>Class</dt>
            <dd>${m.class_name || '-'}</dd>
            <dt>Number</dt>
            <dd class="mono">${m.member_no}</dd>
            <dt>Card</dt>
            <dd class="mono">${m.barcode}</dd>
            <dt>Borrowing</dt>
            <dd class="num">
              ${loans.length} of ${rule?.maxLoans ?? '?'} books · ${rule?.loanDays ?? '?'} day loans
              · ${rule?.maxRenewals ?? 0} renewal${rule?.maxRenewals === 1 ? '' : 's'}
            </dd>
            <dt>Status</dt>
            <dd>
              ${m.status === 'suspended' ? html`<span class="pill bad">Suspended</span> ${m.suspended_reason}` : html`<span class="pill ok">Active</span>`}
            </dd>
            <dt>Fines owed</dt>
            <dd class="num"><strong>KES ${owed}</strong></dd>
          </dl>
        </section>
        ${
          can(role, 'members.suspend')
            ? html`<section class="card">
                <h2>${m.status === 'suspended' ? 'Reinstate' : 'Suspend'}</h2>
                ${
                  m.status === 'suspended'
                    ? html`<form method="post" action="/members/${m.id}/reinstate" data-once>
                        <p class="muted">The member can borrow again immediately.</p>
                        <button class="btn" type="submit">Reinstate ${m.name}</button>
                      </form>`
                    : html`<form method="post" action="/members/${m.id}/suspend" data-once>
                        <div class="field">
                          <label for="sr">Reason</label
                          ><input id="sr" name="reason" required minlength="3" />
                          <div class="hint">
                            A suspended member cannot borrow or reserve. Returns still work.
                          </div>
                        </div>
                        <button class="btn danger" type="submit">Suspend</button>
                      </form>`
                }
              </section>`
            : ''
        }
      </div>
      <section class="card mt4">
        <h2>On loan now</h2>
        ${
          loans.length
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Title</th>
                      <th>Copy</th>
                      <th>Lent</th>
                      <th>Due</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      loans.map(
                        (l) =>
                          html`<tr>
                            <td><strong>${l.title}</strong></td>
                            <td class="mono">${l.barcode}</td>
                            <td class="num">${formatShort(l.loaned_on)}</td>
                            <td class="num">
                              ${formatShort(l.due_on)}
                              ${l.overdue ? html`<span class="pill bad">${l.openDaysLate} open day${l.openDaysLate === 1 ? '' : 's'} late · KES ${l.accruedKes}</span>` : ''}
                            </td>
                            <td class="right">
                              <div class="actions">
                                <form class="plain" method="post" action="/loans/${l.id}/renew">
                                  <input
                                    type="hidden"
                                    name="return"
                                    value="/members/${m.id}"
                                  /><button
                                    class="btn secondary sm"
                                    type="submit"
                                    ${l.overdue ? 'disabled' : ''}
                                  >
                                    Renew
                                  </button>
                                </form>
                                <form class="plain" method="post" action="/loans/${l.id}/return">
                                  <input
                                    type="hidden"
                                    name="return"
                                    value="/members/${m.id}"
                                  /><button class="btn secondary sm" type="submit">Return</button>
                                </form>
                                ${can(role, 'lost.mark') ? html`<form class="plain" method="post" action="/loans/${l.id}/lost" data-once><input type="hidden" name="return" value="/members/${m.id}" /><button class="btn danger sm" type="submit">Mark lost</button></form>` : ''}
                              </div>
                            </td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>`
            : html`<p class="muted">Nothing on loan.</p>`
        }
      </section>
      <section class="card mt4">
        <h2>Fines</h2>
        ${finesBlock}
      </section>
      ${
        res.length
          ? html`<section class="card mt4">
              <h2>Reservations</h2>
              <ul class="loan-list">
                ${join(
                  res.map(
                    (r) =>
                      html`<li>
                        <div>
                          <a class="loan-title" href="/catalogue/${r.book_id}">${r.title}</a>
                          <div class="muted">
                            ${r.status === 'ready' ? `Ready on the hold shelf until ${r.ready_until ? formatDate(r.ready_until) : ''}` : `Waiting, position ${r.position}`}
                          </div>
                        </div>
                        <form class="plain" method="post" action="/reservations/${r.id}/cancel">
                          <input type="hidden" name="return" value="/members/${m.id}" /><button
                            class="btn ghost sm"
                            type="submit"
                          >
                            Cancel
                          </button>
                        </form>
                      </li>`,
                  ),
                )}
              </ul>
            </section>`
          : ''
      }
      <section class="card mt4">
        <h2>History</h2>
        ${
          history.length
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Title</th>
                      <th>Lent</th>
                      <th>Returned</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      history.map(
                        (h) =>
                          html`<tr>
                            <td>${h.title}</td>
                            <td class="num">${h.loaned_on}</td>
                            <td class="num">
                              ${h.status === 'lost' ? html`<span class="pill bad">lost</span>` : h.returned_on}
                            </td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>`
            : html`<p class="muted">No past loans.</p>`
        }
      </section>`;
    return app.view(req, reply, { title: m.name, active: 'members', body });
  });

  app.get('/members/:id/edit', { preHandler: app.guard('members.edit') }, async (req, reply) => {
    const m = getMember(db, id((req.params as Record<string, string>).id) ?? 0);
    if (!m) return reply.redirect('/members');
    return app.view(req, reply, {
      title: `Edit ${m.name}`,
      active: 'members',
      body: html`${pageHead('Edit member', { crumbs: html`<a href="/members/${m.id}">${m.name}</a>` })}${memberForm(`/members/${m.id}/edit`, m)}`,
    });
  });
  app.post('/members/:id/edit', { preHandler: app.guard('members.edit') }, async (req, reply) => {
    const mid = id((req.params as Record<string, string>).id) ?? 0;
    const b = asBody(req.body);
    try {
      updateMember(req.ctx(), mid, memberInput(b));
      flash(reply, 'ok', 'Member saved.');
      return reply.redirect(`/members/${mid}`);
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      return app.view(req, reply, {
        title: 'Edit member',
        active: 'members',
        status: 422,
        body: html`${pageHead('Edit member')}${memberForm(`/members/${mid}/edit`, getMember(db, mid) ?? {}, err.message, b)}`,
      });
    }
  });

  const to = (reply: FastifyReply, member: number, b: Body) => {
    const r = str(b, 'return', 200);
    return reply.redirect(r.startsWith('/') && !r.startsWith('//') ? r : `/members/${member}`);
  };

  app.post(
    '/members/:id/suspend',
    { preHandler: app.guard('members.suspend') },
    async (req, reply) => {
      const mid = id((req.params as Record<string, string>).id) ?? 0;
      try {
        suspendMember(req.ctx(), mid, str(asBody(req.body), 'reason', 200));
        flash(reply, 'warn', 'Member suspended.');
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return reply.redirect(`/members/${mid}`);
    },
  );
  app.post(
    '/members/:id/reinstate',
    { preHandler: app.guard('members.suspend') },
    async (req, reply) => {
      const mid = id((req.params as Record<string, string>).id) ?? 0;
      reinstateMember(req.ctx(), mid);
      flash(reply, 'ok', 'Member reinstated.');
      return reply.redirect(`/members/${mid}`);
    },
  );

  // ---- Loan actions from the member page (the desk has its own scan-driven versions) ------------------------
  const loanAction = (name: 'renew' | 'return' | 'lost', perm: 'desk.use' | 'lost.mark') =>
    app.post(`/loans/:id/${name}`, { preHandler: app.guard(perm) }, async (req, reply) => {
      const lid = id((req.params as Record<string, string>).id) ?? 0;
      const b = asBody(req.body);
      const loan = all<{ member_id: number; copy_id: number }>(
        db,
        'SELECT member_id, copy_id FROM loans WHERE id = ?',
        lid,
      )[0];
      if (!loan) return reply.redirect('/members');
      try {
        if (name === 'renew') {
          const r = renewLoan(req.ctx(), lid);
          flash(reply, 'ok', `Renewed "${r.title}" until ${formatDate(r.dueOn)}.`);
        } else if (name === 'return') {
          const r = returnCopy(req.ctx(), loan.copy_id);
          flash(
            reply,
            r.fine ? 'warn' : 'ok',
            `Returned "${r.title}".${r.fine ? ` Fine KES ${r.fine.amountKes} added.` : ''}`,
          );
        } else {
          const r = markLost(req.ctx(), lid);
          flash(
            reply,
            'warn',
            `"${r.title}" marked lost. Charged KES ${r.replacementKes} replacement${r.overdueKes ? ` and KES ${r.overdueKes} overdue` : ''}.`,
          );
        }
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return to(reply, loan.member_id, b);
    });
  loanAction('renew', 'desk.use');
  loanAction('return', 'desk.use');
  loanAction('lost', 'lost.mark');
}
