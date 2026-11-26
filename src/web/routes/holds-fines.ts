import type { FastifyInstance, FastifyReply } from 'fastify';
import { all } from '../../db/index.ts';
import { RuleError, SYSTEM_ACTOR } from '../../domain/context.ts';
import { formatDate, formatShort } from '../../domain/dates.ts';
import {
  collectFine,
  getFine,
  listOutstandingFines,
  waiveFine,
  writeOffFine,
  balanceOf,
} from '../../domain/ledger.ts';
import { can } from '../../domain/permissions.ts';
import {
  cancelReservation,
  expireHolds,
  listActiveReservations,
} from '../../domain/reservations.ts';
import { asBody, id, int, str, type Body } from '../forms.ts';
import { html, join } from '../html.ts';
import { emptyState, pageHead } from '../layout.ts';

export function registerHoldsAndFinesRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  const flash = (reply: FastifyReply, kind: 'ok' | 'warn' | 'error' | 'info', msg: string) =>
    app.flash(reply, kind, msg);
  const to = (reply: FastifyReply, b: Body, fallback: string) => {
    const r = str(b, 'return', 200);
    return reply.redirect(r.startsWith('/') && !r.startsWith('//') ? r : fallback);
  };

  // ---- Holds ------------------------------------------------------------------------------------------------
  app.get('/reservations', { preHandler: app.guard('reservations.manage') }, async (req, reply) => {
    const ctx = req.ctx();
    expireHolds({ ...ctx, actor: SYSTEM_ACTOR });
    const all_ = listActiveReservations(db);
    const ready = all_.filter((r) => r.status === 'ready');
    const queued = all_.filter((r) => r.status === 'queued');
    const cancel = (rid: number) =>
      html`<form class="plain" method="post" action="/reservations/${rid}/cancel">
        <input type="hidden" name="return" value="/reservations" /><button
          class="btn ghost sm"
          type="submit"
        >
          Cancel
        </button>
      </form>`;
    const body = html`${pageHead('Holds and reservations')}
      <section class="card">
        <h2>Hold shelf: waiting to be collected</h2>
        ${
          ready.length
            ? html`<div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Member</th>
                        <th>Title</th>
                        <th>Copy</th>
                        <th>Collect by</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${join(
                        ready.map(
                          (r) =>
                            html`<tr>
                              <td>
                                <a href="/members/${r.member_id}"
                                  ><strong>${r.member_name}</strong></a
                                >
                                <span class="muted">${r.class_name}</span>
                              </td>
                              <td><a href="/catalogue/${r.book_id}">${r.title}</a></td>
                              <td class="mono">${r.barcode}</td>
                              <td class="num">${r.ready_until ? formatDate(r.ready_until) : ''}</td>
                              <td class="right">${cancel(r.id)}</td>
                            </tr>`,
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
                <p class="hint">
                  A hold lapses after the last collection day and the book goes to the next person
                  in the queue.
                </p>`
            : emptyState('bookmark', 'No books are waiting on the hold shelf.')
        }
      </section>
      <section class="card mt4">
        <h2>Queues</h2>
        ${
          queued.length
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Title</th>
                      <th class="num">Place</th>
                      <th>Member</th>
                      <th>Since</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      queued.map(
                        (r) =>
                          html`<tr>
                            <td><a href="/catalogue/${r.book_id}">${r.title}</a></td>
                            <td class="num">${r.position}</td>
                            <td>
                              <a href="/members/${r.member_id}">${r.member_name}</a>
                              <span class="muted">${r.class_name}</span>
                            </td>
                            <td class="num">${formatShort(r.created_on)}</td>
                            <td class="right">${cancel(r.id)}</td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>`
            : html`<p class="muted">
                Nobody is waiting for a book that is out. To reserve, open the book in the catalogue
                while all copies are on loan.
              </p>`
        }
      </section>`;
    return app.view(req, reply, { title: 'Holds', active: 'holds', body });
  });

  app.post(
    '/reservations/:id/cancel',
    { preHandler: app.guard('reservations.manage') },
    async (req, reply) => {
      try {
        cancelReservation(req.ctx(), id((req.params as Record<string, string>).id) ?? 0);
        flash(reply, 'ok', 'Reservation cancelled.');
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return to(reply, asBody(req.body), '/reservations');
    },
  );

  // ---- Fines ---------------------------------------------------------------------------------------------------
  app.get('/fines', { preHandler: app.guard('fines.view') }, async (req, reply) => {
    const fines = listOutstandingFines(db);
    const byMember = new Map<number, { name: string; cls: string; owed: number; items: number }>();
    for (const f of fines) {
      const e = byMember.get(f.member_id) ?? {
        name: f.member_name,
        cls: f.class_name,
        owed: 0,
        items: 0,
      };
      e.owed += balanceOf(f);
      e.items++;
      byMember.set(f.member_id, e);
    }
    const total = [...byMember.values()].reduce((a, b) => a + b.owed, 0);
    const waivers = can(req.user!.role, 'fines.waive')
      ? all<{ business_date: string; username: string; detail: string }>(
          db,
          "SELECT business_date, username, detail FROM audit_log WHERE action IN ('fine.waive', 'fine.writeoff') ORDER BY id DESC LIMIT 15",
        ).map((w) => ({
          ...w,
          d: JSON.parse(w.detail) as { amountKes: number; reason: string; memberId: number },
        }))
      : [];
    const body = html`${pageHead('Fines')}
      <section class="card">
        <h2>
          Outstanding: <span class="num">KES ${total}</span> from ${byMember.size}
          member${byMember.size === 1 ? '' : 's'}
        </h2>
        ${
          byMember.size
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Class</th>
                      <th class="num">Items</th>
                      <th class="num">Owes (KES)</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      [...byMember.entries()]
                        .sort((a, b) => b[1].owed - a[1].owed)
                        .map(
                          ([mid, e]) =>
                            html`<tr>
                              <td><strong>${e.name}</strong></td>
                              <td>${e.cls}</td>
                              <td class="num">${e.items}</td>
                              <td class="num"><strong>${e.owed}</strong></td>
                              <td class="right">
                                <a class="btn secondary sm" href="/members/${mid}"
                                  >Collect or waive</a
                                >
                              </td>
                            </tr>`,
                        ),
                    )}
                  </tbody>
                </table>
              </div>`
            : emptyState('check', 'No fines outstanding.')
        }
        <p class="hint">
          Fines accrue only on open school days: weekends, half-terms and public holidays are free.
          Payments and waivers are recorded on the member page.
        </p>
      </section>
      ${
        waivers.length
          ? html`<section class="card mt4">
              <h2>Recent waivers and write-offs</h2>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>By</th>
                      <th class="num">KES</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      waivers.map(
                        (w) =>
                          html`<tr>
                            <td class="num">${w.business_date}</td>
                            <td>${w.username}</td>
                            <td class="num">${w.d.amountKes}</td>
                            <td>${w.d.reason}</td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </section>`
          : ''
      }`;
    return app.view(req, reply, { title: 'Fines', active: 'fines', body });
  });

  const fineAction = (
    name: 'pay' | 'waive' | 'writeoff',
    perm: 'fines.collect' | 'fines.waive' | 'fines.writeoff',
  ) =>
    app.post(`/fines/:id/${name}`, { preHandler: app.guard(perm) }, async (req, reply) => {
      const fid = id((req.params as Record<string, string>).id) ?? 0;
      const b = asBody(req.body);
      const fine = getFine(db, fid);
      const back = fine ? `/members/${fine.member_id}` : '/fines';
      try {
        const amount = int(b, 'amount') ?? 0;
        if (name === 'pay') collectFine(req.ctx(), fid, amount);
        else if (name === 'waive') waiveFine(req.ctx(), fid, amount, str(b, 'reason', 300));
        else writeOffFine(req.ctx(), fid, str(b, 'reason', 300));
        flash(
          reply,
          'ok',
          name === 'pay'
            ? `Payment of KES ${amount} recorded.`
            : name === 'waive'
              ? `KES ${amount} waived. The reason is in the audit log.`
              : 'Written off. The reason is in the audit log.',
        );
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return to(reply, b, back);
    });
  fineAction('pay', 'fines.collect');
  fineAction('waive', 'fines.waive');
  fineAction('writeoff', 'fines.writeoff');
}
