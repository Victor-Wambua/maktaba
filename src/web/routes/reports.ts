import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { formatDate, formatShort, monthLabel } from '../../domain/dates.ts';
import { formatKes } from '../../domain/money.ts';
import {
  activityByClass,
  currentTerm,
  listTerms,
  loansByMonth,
  neverBorrowed,
  overdueByClass,
  popularTitles,
  termSummary,
  type TermRow,
} from '../../domain/reports.ts';
import { loadSettings } from '../../domain/settings.ts';
import { columnChart, hBars } from '../charts.ts';
import { selectField } from '../components.ts';
import { asBody, id, str } from '../forms.ts';
import { html, join, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { emptyState, pageHead } from '../layout.ts';

export function registerReportRoutes(app: FastifyInstance): void {
  const { db } = app.deps;
  const guard = { preHandler: app.guard('reports.view') };

  const tabs = (active: string): Safe => {
    const items: [string, string, string][] = [
      ['index', '/reports', 'Overview'],
      ['overdue', '/reports/overdue', 'Overdue'],
      ['popular', '/reports/popular', 'Most borrowed'],
      ['activity', '/reports/activity', 'Reading activity'],
      ['never', '/reports/never-borrowed', 'Never borrowed'],
      ['term', '/reports/term', 'End of term'],
    ];
    return html`<nav class="tabs no-print" aria-label="Reports">
      ${join(items.map(([k, href, label]) => html`<a href="${href}" ${k === active ? 'aria-current="page"' : ''}>${label}</a>`))}
    </nav>`;
  };

  function pickTerm(req: FastifyRequest): { term: TermRow | undefined; terms: TermRow[] } {
    const terms = listTerms(db);
    const wanted = id(str(asBody(req.query), 'term', 12));
    const term = terms.find((t) => t.id === wanted) ?? currentTerm(db, req.ctx().today);
    return { term, terms };
  }
  const termPicker = (path: string, terms: TermRow[], current: TermRow | undefined): Safe =>
    html`<form method="get" action="${path}" class="inline-form no-print">
      ${selectField(
        'Term',
        'term',
        terms.map((t): [string, string] => [String(t.id), t.name]),
        String(current?.id ?? ''),
      )}<button class="btn secondary" type="submit">Show</button>
    </form>`;
  const view = (
    req: FastifyRequest,
    reply: FastifyReply,
    title: string,
    active: string,
    body: Safe,
  ) =>
    app.view(req, reply, {
      title,
      active: 'reports',
      body: html`${pageHead(title)}${tabs(active)}${body}`,
    });

  app.get('/reports', guard, async (req, reply) => {
    const ctx = req.ctx();
    const term = currentTerm(db, ctx.today);
    const links: [string, string, string, string][] = [
      [
        '/reports/overdue',
        'clock',
        'Overdue loans',
        'Who has what, grouped by class, with printable reminder slips.',
      ],
      [
        '/reports/popular',
        'book',
        'Most borrowed titles',
        'What the school actually reads, by term.',
      ],
      [
        '/reports/activity',
        'chart',
        'Reading activity',
        'Loans per class and per month, term by term.',
      ],
      [
        '/reports/never-borrowed',
        'shelf',
        'Never borrowed',
        'Titles nobody has taken out. Candidates for weeding or promotion.',
      ],
      [
        '/reports/term',
        'print',
        'End-of-term summary',
        'One printable page for the head teacher or the board.',
      ],
      ['/inventory', 'scan', 'Shelf check', 'Scan a shelf to find copies that have gone missing.'],
    ];
    const s = term ? termSummary(db, term, ctx.today) : null;
    return view(
      req,
      reply,
      'Reports',
      'index',
      html`${s ? html`<p class="muted">${term!.name}: ${s.loans} loans by ${s.borrowers} readers so far.</p>` : ''}
        <div class="grid cols-3">
          ${join(
            links.map(
              ([href, icon, title, text]) =>
                html`<a class="card stat" href="${href}"
                  ><h2>${icons[icon]} ${title}</h2>
                  <p class="muted">${text}</p></a
                >`,
            ),
          )}
        </div>`,
    );
  });

  // ---- Overdue ----------------------------------------------------------------------------------------------
  app.get('/reports/overdue', guard, async (req, reply) => {
    const today = req.ctx().today;
    const groups = overdueByClass(db, today);
    const total = groups.reduce((a, g) => a + g.loans.length, 0);
    const accrued = groups.reduce((a, g) => a + g.accruedKes, 0);
    const body = html` <div class="actions no-print">
        <a class="btn" href="/reports/overdue/slips"
          >${icons.print} Print reminder slips for every class</a
        >
      </div>
      <p class="mt3">
        <strong class="num">${total}</strong> overdue loan${total === 1 ? '' : 's'} across
        ${groups.length} class${groups.length === 1 ? '' : 'es'}. Fines so far:
        <strong class="num">${formatKes(accrued)}</strong> (open school days only).
      </p>
      ${
        groups.length === 0
          ? emptyState('check', 'Nothing is overdue.')
          : join(
              groups.map(
                (g) =>
                  html`<section class="card mt4">
                    <div class="page-head">
                      <h2>${g.className} <span class="muted">(${g.loans.length})</span></h2>
                      <a
                        class="btn secondary sm no-print"
                        href="/reports/overdue/slips?class=${g.className}"
                        >${icons.print} Slips</a
                      >
                    </div>
                    <div class="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Member</th>
                            <th>Title</th>
                            <th>Due</th>
                            <th class="num">Open days late</th>
                            <th class="num">Fine so far</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${join(
                            g.loans.map(
                              (l) =>
                                html`<tr>
                                  <td><a href="/members/${l.member_id}">${l.member_name}</a></td>
                                  <td>${l.title}</td>
                                  <td class="num">${formatShort(l.due_on)}</td>
                                  <td class="num">${l.openDaysLate}</td>
                                  <td class="num">${l.accruedKes}</td>
                                </tr>`,
                            ),
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>`,
              ),
            )
      }`;
    return view(req, reply, 'Overdue loans', 'overdue', body);
  });

  app.get('/reports/overdue/slips', guard, async (req, reply) => {
    const ctx = req.ctx();
    const cls = str(asBody(req.query), 'class', 60);
    const school = loadSettings(db).schoolName;
    const groups = overdueByClass(db, ctx.today).filter((g) => !cls || g.className === cls);
    const slips = groups.map((g) => {
      const byMember = new Map<number, typeof g.loans>();
      for (const l of g.loans) byMember.set(l.member_id, [...(byMember.get(l.member_id) ?? []), l]);
      return html`<section class="page-break-group">
        <h2 class="no-print">${g.className}</h2>
        ${join(
          [...byMember.values()].map((ls) => {
            const first = ls[0]!;
            const sum = ls.reduce((a, l) => a + l.accruedKes, 0);
            return html`<div class="slip">
              <h3>${school}: library reminder</h3>
              <div>
                <strong>${first.member_name}</strong>, ${first.class_name} ·
                ${formatDate(ctx.today)}
              </div>
              <p>
                These books are past their due date. Please return them to the library as soon as
                you can.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Book</th>
                    <th>Label</th>
                    <th>Was due</th>
                    <th class="num">Open days late</th>
                  </tr>
                </thead>
                <tbody>
                  ${join(
                    ls.map(
                      (l) =>
                        html`<tr>
                          <td>${l.title}</td>
                          <td class="mono">${l.barcode}</td>
                          <td>${formatShort(l.due_on)}</td>
                          <td class="num">${l.openDaysLate}</td>
                        </tr>`,
                    ),
                  )}
                </tbody>
              </table>
              <div>
                ${sum > 0 ? html`Fine so far: <strong>${formatKes(sum)}</strong>. ` : ''}Fines only
                count school days, never weekends or holidays.
              </div>
              <div class="sign">Parent or guardian signature</div>
            </div>`;
          }),
        )}
      </section>`;
    });
    const body = html`${pageHead(cls ? `Reminder slips: ${cls}` : 'Reminder slips', { actions: html`<button class="btn" type="button" data-print>${icons.print} Print</button>` })}
    ${slips.length ? join(slips) : emptyState('check', 'Nothing is overdue, so there are no slips to print.')}`;
    return app.view(req, reply, { title: 'Reminder slips', active: 'reports', body });
  });

  // ---- Popular ------------------------------------------------------------------------------------------------
  app.get('/reports/popular', guard, async (req, reply) => {
    const { term, terms } = pickTerm(req);
    const rows = term ? popularTitles(db, term.start_date, term.end_date, 15) : [];
    const body = html`${termPicker('/reports/popular', terms, term)}
    ${
      rows.length
        ? html`<section class="card mt4">
            <h2>Most borrowed in ${term!.name}</h2>
            ${hBars(
              rows.slice(0, 10).map((r) => ({ label: r.title, value: r.loans })),
              { title: `Most borrowed titles in ${term!.name}` },
            )}
            <div class="table-wrap mt4">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Title</th>
                    <th>Author</th>
                    <th class="num">Loans</th>
                    <th class="num">Different readers</th>
                  </tr>
                </thead>
                <tbody>
                  ${join(
                    rows.map(
                      (r, i) =>
                        html`<tr>
                          <td class="num">${i + 1}</td>
                          <td><a href="/catalogue/${r.book_id}">${r.title}</a></td>
                          <td>${r.authors}</td>
                          <td class="num">${r.loans}</td>
                          <td class="num">${r.borrowers}</td>
                        </tr>`,
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </section>`
        : html`<div class="card mt4">${emptyState('chart', 'No loans in this term yet.')}</div>`
    }`;
    return view(req, reply, 'Most borrowed titles', 'popular', body);
  });

  // ---- Activity -----------------------------------------------------------------------------------------------
  app.get('/reports/activity', guard, async (req, reply) => {
    const { term, terms } = pickTerm(req);
    const classes = term ? activityByClass(db, term.start_date, term.end_date) : [];
    const months = term ? loansByMonth(db, term.start_date, term.end_date) : [];
    const matrix = terms.map((t) => ({
      t,
      rows: new Map(activityByClass(db, t.start_date, t.end_date).map((r) => [r.className, r])),
    }));
    const classNames = [...new Set(matrix.flatMap((m) => [...m.rows.keys()]))].sort();
    const body = html`${termPicker('/reports/activity', terms, term)}
      ${
        term
          ? html`<div class="grid cols-2 mt4">
                <section class="card">
                  <h2>Loans per class, ${term.name}</h2>
                  ${
                    classes.length
                      ? columnChart(
                          classes.map((c) => ({ label: c.className, value: c.loans })),
                          { title: `Loans per class in ${term.name}`, unit: 'loans' },
                        )
                      : emptyState('chart', 'No student classes yet.')
                  }
                </section>
                <section class="card">
                  <h2>Loans per month, ${term.name}</h2>
                  ${
                    months.length
                      ? columnChart(
                          months.map((m) => ({ label: monthLabel(m.month), value: m.loans })),
                          { title: `Loans per month in ${term.name}`, unit: 'loans' },
                        )
                      : emptyState('chart', 'No loans yet.')
                  }
                </section>
              </div>
              <section class="card mt4">
                <h2>Class by class, ${term.name}</h2>
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Class</th>
                        <th class="num">Students</th>
                        <th class="num">Loans</th>
                        <th class="num">Students who borrowed</th>
                        <th class="num">Loans per student</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${join(
                        classes.map(
                          (c) =>
                            html`<tr>
                              <td>${c.className}</td>
                              <td class="num">${c.members}</td>
                              <td class="num">${c.loans}</td>
                              <td class="num">${c.readers}</td>
                              <td class="num">${c.perMember}</td>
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
        <h2>Loans per class, every term</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Class</th>
                ${join(terms.map((t) => html`<th class="num">${t.name}</th>`))}
              </tr>
            </thead>
            <tbody>
              ${join(
                classNames.map(
                  (n) =>
                    html`<tr>
                      <td>${n}</td>
                      ${join(matrix.map((m) => html`<td class="num">${m.rows.get(n)?.loans ?? 0}</td>`))}
                    </tr>`,
                ),
              )}
            </tbody>
          </table>
        </div>
      </section>`;
    return view(req, reply, 'Reading activity', 'activity', body);
  });

  // ---- Never borrowed -------------------------------------------------------------------------------------------
  app.get('/reports/never-borrowed', guard, async (req, reply) => {
    const months = loadSettings(db).neverBorrowedMonths;
    const rows = neverBorrowed(db, req.ctx().today, months);
    const body = html`<p>
        Titles on the shelf for at least ${months} months that have <strong>never</strong> been
        borrowed: ${rows.length}. Consider moving them somewhere visible, promoting them in class,
        or weeding them out. (Change the period under Admin, Settings.)
      </p>
      ${
        rows.length
          ? html`<div class="card">
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Title</th>
                      <th>Author</th>
                      <th>Location</th>
                      <th class="num">Copies</th>
                      <th>On the shelf since</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      rows.map(
                        (r) =>
                          html`<tr>
                            <td><a href="/catalogue/${r.book_id}">${r.title}</a></td>
                            <td>${r.authors}</td>
                            <td>${r.location || '-'}</td>
                            <td class="num">${r.copies}</td>
                            <td class="num">${r.acquired_on}</td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </div>`
          : html`<div class="card">
              ${emptyState('check', 'Every title has been borrowed at least once.')}
            </div>`
      }`;
    return view(req, reply, 'Never borrowed', 'never', body);
  });

  // ---- End of term -------------------------------------------------------------------------------------------------
  app.get('/reports/term', guard, async (req, reply) => {
    const ctx = req.ctx();
    const { term, terms } = pickTerm(req);
    if (!term)
      return view(
        req,
        reply,
        'End of term',
        'term',
        html`<div class="card">
          ${emptyState('chart', 'Add term dates under Admin, Calendar first.')}
        </div>`,
      );
    const s = termSummary(db, term, ctx.today);
    const school = loadSettings(db).schoolName;
    const stat = (label: string, value: string | number) =>
      html`<div class="card stat">
        <span class="value num">${value}</span>
        <p class="label">${label}</p>
      </div>`;
    const body = html`${termPicker('/reports/term', terms, term)}
      <div class="actions no-print mt3">
        <button class="btn" type="button" data-print>${icons.print} Print this summary</button>
      </div>
      <h2 class="print-only">${school}: library summary, ${term.name}</h2>
      <p class="muted">
        ${formatDate(term.start_date)} to
        ${formatDate(term.end_date)}${term.end_date > ctx.today ? ` (term in progress, figures to ${formatDate(ctx.today)})` : ''}
      </p>
      <div class="grid cols-4">
        ${stat('Loans', s.loans)}${stat('Returns', s.returns)}${stat('Different readers', s.borrowers)}${stat('Renewals', s.renewals)}
      </div>
      <div class="grid cols-4 mt4">
        ${stat('Still out at the end', s.stillOut)}${stat('Overdue at the end', s.overdueAtEnd)}${stat('Reported lost', s.lost)}${stat('New copies added', s.newCopies)}
      </div>
      <section class="card mt4">
        <h2>Money (KES)</h2>
        <dl class="kv">
          <dt>Fines charged</dt>
          <dd class="num">${formatKes(s.finesAssessedKes)}</dd>
          <dt>Collected</dt>
          <dd class="num">${formatKes(s.finesCollectedKes)}</dd>
          <dt>Waived or written off</dt>
          <dd class="num">${formatKes(s.finesWaivedKes)}</dd>
        </dl>
        <p class="hint">
          Charged counts fines raised in the term; collected and waived count what was recorded in
          the term, which may relate to earlier fines.
        </p>
      </section>
      <div class="grid cols-2 mt4">
        <section class="card">
          <h2>Top 10 titles</h2>
          ${
            s.topTitles.length
              ? hBars(
                  s.topTitles.map((t) => ({ label: t.title, value: t.loans })),
                  { title: 'Top titles this term', labelWidth: 220 },
                )
              : html`<p class="muted">No loans.</p>`
          }
        </section>
        <section class="card">
          <h2>Loans per class</h2>
          ${
            s.classes.length
              ? columnChart(
                  s.classes.map((c) => ({ label: c.className, value: c.loans })),
                  { title: 'Loans per class this term', unit: 'loans' },
                )
              : html`<p class="muted">No classes.</p>`
          }
          <h3 class="mt4">Most active readers</h3>
          <ol>
            ${join(s.topReaders.map((r) => html`<li>${r.name} <span class="muted">${r.class_name}</span>: ${r.loans}</li>`))}
          </ol>
        </section>
      </div>`;
    return view(req, reply, 'End-of-term summary', 'term', body);
  });
}
