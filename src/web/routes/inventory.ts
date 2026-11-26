import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { RuleError } from '../../domain/context.ts';
import {
  closeSession,
  getSession,
  listLocations,
  listSessions,
  markCopyMissing,
  scanCopyOnShelf,
  shelfReport,
  startSession,
  type ScanOutcome,
} from '../../domain/inventory.ts';
import { can } from '../../domain/permissions.ts';
import { selectField } from '../components.ts';
import { asBody, id, str } from '../forms.ts';
import { html, join, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { emptyState, pageHead } from '../layout.ts';

interface Feedback {
  kind: 'success' | 'warn' | 'error' | 'info';
  message: string;
  detail?: string;
}

function describe(o: ScanOutcome): Feedback {
  switch (o.kind) {
    case 'ok':
      return { kind: 'success', message: `On the shelf: ${o.title}`, detail: o.copy.barcode };
    case 'again':
      return { kind: 'info', message: `Already scanned: ${o.title}`, detail: o.copy.barcode };
    case 'elsewhere':
      return {
        kind: 'warn',
        message: `Wrong shelf: ${o.title}`,
        detail: `Records say ${o.shelvedAt || 'no location'}. Move it, or update its location on the catalogue page.`,
      };
    case 'on_loan':
      return {
        kind: 'warn',
        message: `Recorded as on loan: ${o.title}`,
        detail:
          'It is on the shelf, so a return was probably never scanned. Check the member page.',
      };
    case 'lost_found':
      return {
        kind: 'warn',
        message: `Found a lost book: ${o.title}`,
        detail: 'Open it in the catalogue and restore it to the shelf.',
      };
    case 'other':
      return {
        kind: 'warn',
        message: `Unexpected: ${o.title}`,
        detail: `Its status is "${o.note}".`,
      };
    case 'unknown':
      return {
        kind: 'error',
        message: `Unknown label ${o.code}`,
        detail: 'No copy has this barcode.',
      };
  }
}

export function registerInventoryRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  const guard = { preHandler: app.guard('inventory.run') };
  const last = new Map<number, Feedback>();

  const panel = (req: FastifyRequest, sessionId: number, fb: Feedback | null): Safe => {
    const r = shelfReport(db, sessionId);
    const open = !r.session.closed_on;
    const canLose = can(req.user!.role, 'lost.mark');
    const feedback = fb
      ? html`<div
          id="feedback"
          class="feedback ${fb.kind} flash"
          data-tone="${fb.kind === 'success' || fb.kind === 'info' ? 'ok' : fb.kind === 'warn' ? 'warn' : 'error'}"
          role="${fb.kind === 'error' ? 'alert' : 'status'}"
        >
          ${icons[fb.kind === 'success' ? 'check' : fb.kind === 'error' ? 'x' : 'alert']}
          <div>
            <div class="msg">${fb.message}</div>
            ${fb.detail ? html`<div class="detail">${fb.detail}</div>` : ''}
          </div>
        </div>`
      : html`<div id="feedback" class="feedback idle" role="status" data-tone="">
          ${icons.shelf}
          <div>
            <div class="msg">Scan every book on shelf ${r.session.location}</div>
            <div class="detail">
              ${r.expected} should be here. Anything not scanned will be listed as missing.
            </div>
          </div>
        </div>`;
    return html`<div id="desk-panel">
      ${feedback}
      <div class="grid cols-3">
        <div class="card stat">
          <span class="value num">${r.found} / ${r.expected}</span>
          <p class="label">Found where expected</p>
        </div>
        <div class="card stat">
          <span class="value num">${r.missing.length}</span>
          <p class="label">Not scanned (missing so far)</p>
        </div>
        <div class="card stat">
          <span class="value num">${r.discrepancies.length}</span>
          <p class="label">Scanned but not matching the records</p>
        </div>
      </div>
      ${
        r.discrepancies.length
          ? html`<section class="card mt4">
              <h2>Does not match the records</h2>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Copy</th>
                      <th>Title</th>
                      <th>Issue</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      r.discrepancies.map(
                        (d) =>
                          html`<tr>
                            <td class="mono">${d.barcode}</td>
                            <td>${d.title}</td>
                            <td>${d.issue}</td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </section>`
          : ''
      }
      <section class="card mt4">
        <h2>Not scanned yet (${r.missing.length})</h2>
        ${
          r.missing.length
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Accession</th>
                      <th>Barcode</th>
                      <th>Title</th>
                      <th>Author</th>
                      ${open && canLose ? html`<th></th>` : ''}
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      r.missing.slice(0, 200).map(
                        (m) =>
                          html`<tr>
                            <td class="mono">${m.accession_no}</td>
                            <td class="mono">${m.barcode}</td>
                            <td>${m.title}</td>
                            <td>${m.authors}</td>
                            ${
                              open && canLose
                                ? html`<td class="right">
                                    <form
                                      class="plain"
                                      method="post"
                                      action="/inventory/${sessionId}/missing/${m.id}"
                                      data-once
                                    >
                                      <button class="btn danger sm" type="submit">
                                        Mark missing
                                      </button>
                                    </form>
                                  </td>`
                                : ''
                            }
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>`
            : html`<p class="muted">
                Nothing missing. Every copy that should be on this shelf has been scanned.
              </p>`
        }
      </section>
    </div>`;
  };

  app.get('/inventory', guard, async (req, reply) => {
    const locations = listLocations(db);
    const sessions = listSessions(db);
    const body = html`${pageHead('Shelf check')}
      <section class="card">
        <h2>Start a shelf check</h2>
        <p>
          Pick a shelf, then scan every book on it with the desk scanner. Maktaba lists what should
          be there but was not scanned, and what was scanned but does not belong.
        </p>
        ${
          locations.length
            ? html`<form method="post" action="/inventory/start" class="inline-form" data-once>
                ${selectField(
                  'Shelf or location',
                  'location',
                  locations.map((l): [string, string] => [l, l]),
                  locations[0] ?? '',
                )}<button class="btn lg" type="submit">Start scanning</button>
              </form>`
            : emptyState('shelf', 'No copies have a shelf location yet. Add one when cataloguing.')
        }
      </section>
      <section class="card mt4">
        <h2>Earlier checks</h2>
        ${
          sessions.length
            ? html`<ul class="loan-list">
                ${join(
                  sessions.map(
                    (s) =>
                      html`<li>
                        <div>
                          <a class="loan-title" href="/inventory/${s.id}">${s.location}</a>
                          <div class="muted">${s.started_on} by ${s.started_by}</div>
                        </div>
                        ${s.closed_on ? html`<span class="pill ok">Closed ${s.closed_on}</span>` : html`<span class="pill warn">Open</span>`}
                      </li>`,
                  ),
                )}
              </ul>`
            : html`<p class="muted">None yet.</p>`
        }
      </section>`;
    return app.view(req, reply, { title: 'Shelf check', active: 'inventory', body });
  });

  app.post('/inventory/start', guard, async (req, reply) => {
    try {
      const sid = startSession(req.ctx(), str(asBody(req.body), 'location', 60));
      return reply.redirect(`/inventory/${sid}`);
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      app.flash(reply, 'error', err.message);
      return reply.redirect('/inventory');
    }
  });

  app.get('/inventory/:id', guard, async (req, reply) => {
    const sid = id((req.params as Record<string, string>).id) ?? 0;
    const s = getSession(db, sid);
    if (!s) return reply.redirect('/inventory');
    const fb = last.get(sid) ?? null;
    last.delete(sid);
    const body = html`${pageHead(`Shelf ${s.location}`, { crumbs: html`<a href="/inventory">Shelf check</a>`, actions: s.closed_on ? html`<span class="pill ok">Closed ${s.closed_on}</span>` : html`<form class="plain" method="post" action="/inventory/${sid}/close" data-once><button class="btn secondary" type="submit">Finish this check</button></form>` })}
      ${
        s.closed_on
          ? ''
          : html`<section class="card scan-card">
              <div class="scan-mode">${icons.scan}<span>Scan each book on the shelf.</span></div>
              <form
                id="scan-form"
                method="post"
                action="/inventory/${sid}/scan"
                hx-post="/inventory/${sid}/scan"
                hx-target="#desk-panel"
                hx-swap="outerHTML"
                hx-sync="this:queue all"
                autocomplete="off"
              >
                <div class="scan-input">
                  <label class="sr-only" for="scan">Scan a book label</label
                  ><input
                    id="scan"
                    name="code"
                    type="text"
                    autofocus
                    autocomplete="off"
                    autocapitalize="characters"
                    spellcheck="false"
                    placeholder="Scan here"
                  /><button class="btn lg" type="submit">Go</button>
                </div>
              </form>
            </section>`
      }
      <div class="mt4">${panel(req, sid, fb)}</div>
      <script src="/js/desk.js" defer></script>`;
    return app.view(req, reply, { title: `Shelf ${s.location}`, active: 'inventory', body });
  });

  const respond = (req: FastifyRequest, reply: FastifyReply, sid: number, fb: Feedback | null) => {
    if (req.headers['hx-request'])
      return reply.type('text/html; charset=utf-8').send(panel(req, sid, fb).value);
    if (fb) last.set(sid, fb);
    return reply.redirect(`/inventory/${sid}`);
  };

  app.post('/inventory/:id/scan', guard, async (req, reply) => {
    const sid = id((req.params as Record<string, string>).id) ?? 0;
    const code = str(asBody(req.body), 'code', 60);
    let fb: Feedback | null = null;
    if (code) {
      try {
        fb = describe(scanCopyOnShelf(req.ctx(), sid, code));
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        fb = { kind: 'error', message: err.message };
      }
    }
    return respond(req, reply, sid, fb);
  });

  app.post('/inventory/:id/missing/:copy', guard, async (req, reply) => {
    const p = req.params as Record<string, string>;
    try {
      markCopyMissing(req.ctx(), id(p.copy) ?? 0);
      app.flash(reply, 'warn', 'Copy marked missing and taken off the shelf records.');
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      app.flash(reply, 'error', err.message);
    }
    return reply.redirect(`/inventory/${id(p.id) ?? 0}`);
  });

  app.post('/inventory/:id/close', guard, async (req, reply) => {
    const sid = id((req.params as Record<string, string>).id) ?? 0;
    closeSession(req.ctx(), sid);
    app.flash(reply, 'ok', 'Shelf check finished and saved.');
    return reply.redirect(`/inventory/${sid}`);
  });
}
