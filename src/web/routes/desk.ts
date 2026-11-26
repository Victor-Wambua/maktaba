import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { openLoansForMember, loadRules } from '../../domain/circulation.ts';
import { SYSTEM_ACTOR, type Ctx } from '../../domain/context.ts';
import {
  processScan,
  recentDeskEvents,
  renewAtDesk,
  todaysDeskCounts,
  type Feedback,
  type ScanOutcome,
} from '../../domain/desk.ts';
import { formatDate, formatShort } from '../../domain/dates.ts';
import { outstandingKes } from '../../domain/ledger.ts';
import { getMember, type Member } from '../../domain/members.ts';
import { expireHolds, listMemberReservations } from '../../domain/reservations.ts';
import { asBody, id, str } from '../forms.ts';
import { html, join, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { pageHead } from '../layout.ts';

interface DeskState {
  memberId: number | null;
  feedback: Feedback | null;
  candidates: Member[];
}

const KIND_ICON: Record<string, string> = {
  success: 'check',
  info: 'search',
  warn: 'alert',
  error: 'x',
};
const TONE: Record<string, string> = { success: 'ok', info: 'ok', warn: 'warn', error: 'error' };

export function registerDeskRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  // One desk state per signed-in user, held in memory. Losing it on restart only means "scan the card again".
  const states = new Map<number, DeskState>();
  const stateOf = (req: FastifyRequest): DeskState => {
    const uid = req.user?.id ?? 0;
    let s = states.get(uid);
    if (!s) states.set(uid, (s = { memberId: null, feedback: null, candidates: [] }));
    return s;
  };

  function hint(member: Member | undefined): Safe {
    return html`<div id="scan-hint" class="scan-mode" hx-swap-oob="true">
      ${icons.scan}
      <span
        >${member ? html`Lending to <strong>${member.name}</strong>. Scan books to lend, or scan a book that is out to return it.` : 'Scan a member card to lend, or scan a book on its own to return it.'}</span
      >
    </div>`;
  }

  function panel(ctx: Ctx, state: DeskState, oob: boolean): Safe {
    const member = state.memberId ? getMember(db, state.memberId) : undefined;
    const rules = loadRules(db);
    const fb = state.feedback;
    const rule = member ? rules.types.get(member.type) : undefined;
    const loans = member ? openLoansForMember(db, member.id, ctx.today, rules) : [];
    const holds = member ? listMemberReservations(db, member.id) : [];
    const owed = member ? outstandingKes(db, member.id) : 0;
    const events = recentDeskEvents(ctx);
    const counts = todaysDeskCounts(ctx);
    const feedbackBlock = fb
      ? html`<div
          id="feedback"
          class="feedback ${fb.kind} flash"
          data-tone="${TONE[fb.kind]}"
          role="${fb.kind === 'error' ? 'alert' : 'status'}"
        >
          ${icons[KIND_ICON[fb.kind] as string]}
          <div>
            <div class="msg">${fb.message}</div>
            ${fb.detail ? html`<div class="detail">${fb.detail}</div>` : ''}
          </div>
        </div>`
      : html`<div id="feedback" class="feedback idle" role="status" data-tone="">
          ${icons.scan}
          <div>
            <div class="msg">Ready to scan</div>
            <div class="detail">
              Results appear here. Green means done, amber means look, red means stop.
            </div>
          </div>
        </div>`;

    return html`<div id="desk-panel">
      ${oob ? hint(member) : ''} ${feedbackBlock}
      ${
        state.candidates.length
          ? html`<div class="card">
              <h3>Which member?</h3>
              <ul class="candidates">
                ${join(
                  state.candidates.map(
                    (c) =>
                      html`<li>
                        <button
                          class="btn secondary"
                          type="button"
                          hx-post="/desk/select"
                          hx-vals='{"member":"${c.id}"}'
                          hx-target="#desk-panel"
                          hx-swap="outerHTML"
                        >
                          <span>${c.name}</span
                          ><span class="muted">${c.class_name} · ${c.member_no}</span>
                        </button>
                      </li>`,
                  ),
                )}
              </ul>
            </div>`
          : ''
      }
      <div class="desk">
        <section class="card" aria-label="Current member">
          ${
            member
              ? html`<div class="member-head">
                    <div>
                      <h2>${member.name}</h2>
                      <div class="muted">
                        ${rule?.label ?? member.type}${member.class_name ? ` · ${member.class_name}` : ''}
                        · <span class="mono">${member.member_no}</span>
                      </div>
                    </div>
                    <div class="actions">
                      ${member.status === 'suspended' ? html`<span class="pill bad">Suspended</span>` : ''}
                      ${owed > 0 ? html`<a class="pill warn" href="/members/${member.id}">Owes KES ${owed}</a>` : ''}
                      <button
                        id="clear-btn"
                        class="btn ghost sm"
                        type="button"
                        hx-post="/desk/clear"
                        hx-target="#desk-panel"
                        hx-swap="outerHTML"
                      >
                        Done <kbd>Esc</kbd>
                      </button>
                    </div>
                  </div>
                  <div
                    class="slots"
                    role="img"
                    aria-label="${loans.length} of ${rule?.maxLoans ?? 0} loans used"
                  >
                    ${join(
                      Array.from(
                        { length: rule?.maxLoans ?? 0 },
                        (_, i) =>
                          html`<span class="slot ${i < loans.length ? 'used' : ''}"></span>`,
                      ),
                    )}
                  </div>
                  ${
                    loans.length
                      ? html`<ul class="loan-list">
                          ${join(
                            loans.map(
                              (l) =>
                                html`<li>
                                  <div>
                                    <div class="loan-title">${l.title}</div>
                                    <div class="muted">
                                      <span class="mono">${l.barcode}</span> · due
                                      ${formatShort(l.due_on)}${l.overdue ? html` · <strong class="pill bad">${l.openDaysLate} open day${l.openDaysLate === 1 ? '' : 's'} late${l.accruedKes ? `, KES ${l.accruedKes} so far` : ''}</strong>` : ''}
                                    </div>
                                  </div>
                                  <button
                                    class="btn secondary sm"
                                    type="button"
                                    hx-post="/desk/renew/${l.id}"
                                    hx-target="#desk-panel"
                                    hx-swap="outerHTML"
                                    ${l.overdue ? 'disabled' : ''}
                                  >
                                    Renew
                                  </button>
                                </li>`,
                            ),
                          )}
                        </ul>`
                      : html`<p class="muted">No books out. Scan the first book to lend it.</p>`
                  }
                  ${
                    holds.length
                      ? html`<h3 class="mt4">Reservations</h3>
                          <ul class="loan-list">
                            ${join(
                              holds.map(
                                (h) =>
                                  html`<li>
                                    <div>
                                      <div class="loan-title">${h.title}</div>
                                      <div class="muted">
                                        ${h.status === 'ready' ? `On the hold shelf until ${h.ready_until ? formatDate(h.ready_until) : ''}${h.barcode ? ` (${h.barcode})` : ''}` : `Queued, position ${h.position}`}
                                      </div>
                                    </div>
                                    <span class="pill ${h.status === 'ready' ? 'ok' : ''}"
                                      >${h.status === 'ready' ? 'Ready' : 'Waiting'}</span
                                    >
                                  </li>`,
                              ),
                            )}
                          </ul>`
                      : ''
                  }
                  <p class="mt3">
                    <a href="/members/${member.id}">Full record, fines and history</a>
                  </p>`
              : html`<h2>No member loaded</h2>
                  <p class="muted">
                    Scan a member card to start lending. To return a book you do not need a card:
                    just scan the book.
                  </p>
                  <p class="muted">
                    Today at this desk: <strong class="num">${counts.lent}</strong> lent,
                    <strong class="num">${counts.returned}</strong> returned.
                  </p>`
          }
        </section>
        <section class="card" aria-label="Recent activity">
          <h3>Recent at the desk</h3>
          ${
            events.length
              ? html`<ul class="loan-list">
                  ${join(
                    events.map(
                      (e) =>
                        html`<li>
                          <div>
                            <span class="loan-title">${e.title ?? 'A book'}</span>
                            <div class="muted">
                              ${e.action === 'loan.checkout' ? 'Lent to' : 'Returned by'}
                              ${e.member ?? 'a member'}
                            </div>
                          </div>
                          <span class="muted num">${e.at.slice(11, 16)}</span>
                        </li>`,
                    ),
                  )}
                </ul>`
              : html`<p class="muted">Nothing yet today.</p>`
          }
        </section>
      </div>
    </div>`;
  }

  function respond(req: FastifyRequest, reply: FastifyReply, state: DeskState) {
    const ctx = req.ctx();
    if (req.headers['hx-request'])
      return reply.type('text/html; charset=utf-8').send(panel(ctx, state, true).value);
    return reply.redirect('/desk');
  }

  function apply(state: DeskState, out: ScanOutcome): void {
    state.memberId = out.memberId;
    state.feedback = out.feedback;
    state.candidates = out.candidates;
  }

  app.get('/desk', { preHandler: app.guard('desk.use') }, async (req, reply) => {
    const ctx = req.ctx();
    expireHolds({ ...ctx, actor: SYSTEM_ACTOR });
    const state = stateOf(req);
    const body = html` ${pageHead('Circulation desk')}
      <section class="card scan-card" aria-label="Scan">
        <div id="scan-hint" class="scan-mode">
          ${icons.scan}<span
            >${state.memberId ? 'Scan books to lend, or a book that is out to return it.' : 'Scan a member card to lend, or scan a book on its own to return it.'}</span
          >
        </div>
        <form
          id="scan-form"
          method="post"
          action="/desk/scan"
          hx-post="/desk/scan"
          hx-target="#desk-panel"
          hx-swap="outerHTML"
          hx-sync="this:queue all"
          autocomplete="off"
        >
          <div class="scan-input">
            <label class="sr-only" for="scan"
              >Scan or type a member card, book label, member number or name</label
            >
            <input
              id="scan"
              name="code"
              type="text"
              autofocus
              autocomplete="off"
              autocapitalize="characters"
              spellcheck="false"
              enterkeyhint="go"
              placeholder="Scan here"
            />
            <button class="btn lg" type="submit">Go</button>
            <button
              id="sound-btn"
              class="btn secondary lg"
              type="button"
              aria-pressed="true"
              title="Scan sounds on or off"
            >
              ${icons.sound}<span class="sr-only">Sounds</span>
            </button>
          </div>
        </form>
        <div class="keys">
          <span><kbd>Enter</kbd> after each scan (the scanner does this)</span
          ><span><kbd>Esc</kbd> next member</span
          ><span>Type a name or number if a card is missing</span>
        </div>
      </section>
      <div class="mt4">${panel(ctx, state, false)}</div>
      <script src="/js/desk.js" defer></script>`;
    // Feedback is shown once: clear it after rendering so a refresh does not repeat a result.
    const res = app.view(req, reply, { title: 'Desk', active: 'desk', body });
    state.feedback = null;
    state.candidates = [];
    return res;
  });

  app.post('/desk/scan', { preHandler: app.guard('desk.use') }, async (req, reply) => {
    const state = stateOf(req);
    apply(state, processScan(req.ctx(), state.memberId, str(asBody(req.body), 'code', 120)));
    return respond(req, reply, state);
  });

  app.post('/desk/clear', { preHandler: app.guard('desk.use') }, async (req, reply) => {
    const state = stateOf(req);
    apply(state, processScan(req.ctx(), state.memberId, 'DONE'));
    return respond(req, reply, state);
  });

  app.post('/desk/select', { preHandler: app.guard('desk.use') }, async (req, reply) => {
    const state = stateOf(req);
    const mid = id(str(asBody(req.body), 'member', 12));
    const m = mid ? getMember(db, mid) : undefined;
    if (m) apply(state, processScan(req.ctx(), state.memberId, m.barcode));
    return respond(req, reply, state);
  });

  app.post('/desk/renew/:loanId', { preHandler: app.guard('desk.use') }, async (req, reply) => {
    const state = stateOf(req);
    const lid = id((req.params as Record<string, string>).loanId);
    if (lid) apply(state, renewAtDesk(req.ctx(), state.memberId, lid));
    return respond(req, reply, state);
  });
}
