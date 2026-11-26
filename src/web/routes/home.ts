import type { FastifyInstance } from 'fastify';
import { all, scalar } from '../../db/index.ts';
import { nextOpenDay } from '../../domain/calendar.ts';
import { SYSTEM_ACTOR } from '../../domain/context.ts';
import { formatDate, formatShort } from '../../domain/dates.ts';
import { can } from '../../domain/permissions.ts';
import { expireHolds, listActiveReservations } from '../../domain/reservations.ts';
import { overdueLoans } from '../../domain/reports.ts';
import { loadCalendar } from '../../domain/settings.ts';
import { formatKes } from '../../domain/money.ts';
import { html, join } from '../html.ts';
import { icons } from '../icons.ts';
import { emptyState, pageHead } from '../layout.ts';

export function registerHomeRoutes(app: FastifyInstance): void {
  const { db } = app.deps;

  app.get('/', async (req, reply) => {
    const ctx = req.ctx();
    const user = req.user!;
    expireHolds({ ...ctx, actor: SYSTEM_ACTOR });
    const today = ctx.today;
    const onLoan = scalar(db, "SELECT COUNT(*) FROM loans WHERE status = 'open'");
    const overdue = overdueLoans(db, today);
    const ready = listActiveReservations(db).filter((r) => r.status === 'ready');
    const owed = scalar(
      db,
      'SELECT COALESCE(SUM(amount_kes - paid_kes - waived_kes), 0) FROM fines',
    );
    const cal = loadCalendar(db);
    const next = nextOpenDay(cal, today);
    const titles = scalar(db, 'SELECT COUNT(*) FROM books');
    const members = scalar(db, "SELECT COUNT(*) FROM members WHERE status = 'active'");

    const recent = can(user.role, 'audit.view')
      ? all<{
          at: string;
          username: string;
          action: string;
          entity: string;
          entity_id: number | null;
        }>(
          db,
          'SELECT at, username, action, entity, entity_id FROM audit_log ORDER BY id DESC LIMIT 8',
        )
      : [];

    const body = html` ${pageHead(`Welcome back, ${user.display_name.split(' ')[0]}`, {
        actions: html`${can(user.role, 'desk.use') ? html`<a class="btn lg" href="/desk">${icons.scan} Open the desk</a>` : ''}
        ${can(user.role, 'catalogue.edit') ? html`<a class="btn secondary lg" href="/catalogue/new">${icons.plus} Add a book</a>` : ''}`,
      })}
      <div class="grid cols-4">
        <a class="card stat" href="/reports/overdue"
          ><span class="value num">${overdue.length}</span>
          <p class="label">Overdue loans</p></a
        >
        <div class="card stat">
          <span class="value num">${onLoan}</span>
          <p class="label">Books out on loan</p>
        </div>
        <a class="card stat" href="/reservations"
          ><span class="value num">${ready.length}</span>
          <p class="label">Holds waiting on the shelf</p></a
        >
        <a class="card stat" href="/fines"
          ><span class="value num">${formatKes(owed)}</span>
          <p class="label">Fines owed</p></a
        >
      </div>
      <div class="grid cols-2 mt4">
        <section class="card">
          <h2>Needs attention</h2>
          ${
            overdue.length === 0 && ready.length === 0
              ? emptyState('check', 'Nothing overdue and no holds waiting. A quiet day.')
              : html`<ul class="loan-list">
                    ${join(
                      overdue.slice(0, 6).map(
                        (l) =>
                          html`<li>
                            <div>
                              <a class="loan-title" href="/members/${l.member_id}"
                                >${l.member_name}</a
                              >
                              <span class="muted">${l.class_name}</span><br /><span class="muted"
                                >${l.title}, due ${formatShort(l.due_on)}</span
                              >
                            </div>
                            <span class="pill bad num"
                              >${l.openDaysLate} open day${l.openDaysLate === 1 ? '' : 's'}
                              late</span
                            >
                          </li>`,
                      ),
                    )}
                    ${join(
                      ready.slice(0, 4).map(
                        (r) =>
                          html`<li>
                            <div>
                              <a class="loan-title" href="/members/${r.member_id}"
                                >${r.member_name}</a
                              >
                              <span class="muted">${r.class_name}</span><br /><span class="muted"
                                >Hold ready: ${r.title}</span
                              >
                            </div>
                            <span class="pill info"
                              >until ${r.ready_until ? formatShort(r.ready_until) : '-'}</span
                            >
                          </li>`,
                      ),
                    )}
                  </ul>
                  ${overdue.length > 6 ? html`<p><a href="/reports/overdue">See all ${overdue.length} overdue loans</a></p>` : ''}`
          }
        </section>
        <section class="card">
          <h2>The library today</h2>
          <dl class="kv">
            <dt>Date</dt>
            <dd>${formatDate(today)}</dd>
            <dt>Lending day?</dt>
            <dd>
              ${next === today ? 'Yes, school is open' : `No. Next open day is ${next ? formatDate(next) : 'not in the calendar'}`}
            </dd>
            <dt>Catalogue</dt>
            <dd class="num">${titles} titles</dd>
            <dt>Active members</dt>
            <dd class="num">${members}</dd>
          </dl>
          ${can(user.role, 'settings.edit') ? html`<p class="mt3"><a href="/settings/calendar">Edit term dates and holidays</a></p>` : ''}
        </section>
      </div>
      ${
        recent.length
          ? html`<section class="card mt4">
              <h2>Latest activity</h2>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>What</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      recent.map(
                        (r) =>
                          html`<tr>
                            <td class="num">${r.at.slice(0, 16).replace('T', ' ')}</td>
                            <td>${r.username}</td>
                            <td>
                              ${r.action}
                              <span class="muted">${r.entity} #${r.entity_id ?? ''}</span>
                            </td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>
              <p><a href="/audit">Open the full audit log</a></p>
            </section>`
          : ''
      }`;
    return app.view(req, reply, { title: 'Home', body });
  });
}
