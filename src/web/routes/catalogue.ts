import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { all, get } from '../../db/index.ts';
import {
  CONDITIONS,
  addCopies,
  availability,
  getBook,
  getCopy,
  listCopies,
  updateBook,
  updateCopy,
  withdrawCopy,
  createBook,
  type Book,
  type Condition,
} from '../../domain/catalogue.ts';
import {
  EXPORT_HEADERS,
  errorReportCsv,
  exportCatalogueCsv,
  importBooksCsv,
  type ImportReport,
} from '../../domain/catalogue-io.ts';
import { copyLoanHistory, recoverLost } from '../../domain/circulation.ts';
import { RuleError } from '../../domain/context.ts';
import { formatShort } from '../../domain/dates.ts';
import { parseIsbn } from '../../domain/isbn.ts';
import { resolveMember } from '../../domain/members.ts';
import { parseKes } from '../../domain/money.ts';
import { can } from '../../domain/permissions.ts';
import { cancelReservation, listBookReservations, reserve } from '../../domain/reservations.ts';
import { browseBooks, searchBooks, type SearchHit } from '../../domain/search.ts';
import { qrSvg } from '../../domain/qr.ts';
import {
  availability as availabilityPill,
  copyStatusPill,
  field,
  selectField,
} from '../components.ts';
import { asBody, id, int, str, type Body } from '../forms.ts';
import { html, join, raw, type Safe } from '../html.ts';
import { icons } from '../icons.ts';
import { emptyState, pageHead } from '../layout.ts';

const PAGE = 30;

function resultsTable(
  hits: SearchHit[],
  opts: { corrected: string | null; q: string; mode: string; offset: number; more: boolean },
): Safe {
  if (hits.length === 0) {
    return html`<div id="results">
      ${emptyState('search', opts.q ? `No books match "${opts.q}". Check the spelling, or try an author or subject.` : 'The catalogue is empty.', html`<a class="btn" href="/catalogue/new">Add the first book</a>`)}
    </div>`;
  }
  return html`<div id="results">
    ${
      opts.corrected
        ? html`<p class="notice info" role="status">
            ${icons.search}<span
              >Showing results for <strong>${opts.corrected}</strong> (typo-tolerant search).</span
            >
          </p>`
        : ''
    }
    ${opts.mode === 'any-word' ? html`<p class="notice info" role="status">${icons.search}<span>No book matched every word, so these match some of them.</span></p>` : ''}
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Author</th>
            <th>Subjects</th>
            <th>ISBN</th>
            <th class="num">Copies</th>
          </tr>
        </thead>
        <tbody>
          ${join(
            hits.map(
              (b) =>
                html`<tr>
                  <td>
                    <a href="/catalogue/${b.id}"><strong>${b.title}</strong></a>
                  </td>
                  <td>${b.authors}</td>
                  <td class="muted">${b.subjects}</td>
                  <td class="mono">${b.isbn13 ?? ''}</td>
                  <td class="num">${availabilityPill(b.available, b.copies)}</td>
                </tr>`,
            ),
          )}
        </tbody>
      </table>
    </div>
    ${
      opts.mode === 'browse' && (opts.more || opts.offset > 0)
        ? html`<p class="actions mt3">
            ${opts.offset > 0 ? html`<a class="btn secondary sm" href="/catalogue?offset=${Math.max(0, opts.offset - PAGE)}">Previous</a>` : ''}${opts.more ? html`<a class="btn secondary sm" href="/catalogue?offset=${opts.offset + PAGE}">Next</a>` : ''}
          </p>`
        : ''
    }
  </div>`;
}

function bookForm(
  action: string,
  b: Partial<Book> & { isbn?: string },
  o: { copies?: boolean; metadataEnabled: boolean; error?: string; values?: Body },
): Safe {
  const v = (k: string, fallback: unknown = '') =>
    o.values && k in o.values ? String(o.values[k]) : String(fallback ?? '');
  return html` ${
      o.error
        ? html`<div class="notice error" role="alert">
            ${icons.alert}
            <div>${o.error}</div>
          </div>`
        : ''
    }
    <form method="post" action="${action}" class="card" data-once>
      <h2>Book details</h2>
      <div class="form-grid">
        <div class="field">
          <label for="f-isbn">ISBN (10 or 13 digits)</label>
          <input
            id="f-isbn"
            name="isbn"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            value="${v('isbn', b.isbn13)}"
            aria-describedby="isbn-msg"
            hx-get="/catalogue/isbn-check"
            hx-trigger="input changed delay:300ms, blur"
            hx-target="#isbn-msg"
            hx-swap="outerHTML"
          />
          <div id="isbn-msg" class="field-msg" role="status"></div>
          ${
            o.metadataEnabled
              ? html`<button
                    class="btn secondary sm mt3"
                    type="button"
                    hx-post="/catalogue/lookup"
                    hx-include="#f-isbn"
                    hx-target="#meta-fields"
                    hx-swap="outerHTML"
                  >
                    Look up details online
                  </button>
                  <div class="hint">
                    Sends only the ISBN to Open Library. You can edit everything afterwards.
                  </div>`
              : html`<div class="hint">
                  Online lookup is switched off (the default), so nothing leaves this computer. Type
                  the details below.
                </div>`
          }
        </div>
      </div>
      ${metaFields(b, v)}
      ${
        o.copies
          ? html`<h2 class="mt4">Copies on the shelf</h2>
              <div class="form-grid">
                ${field('How many copies?', 'count', { type: 'number', value: v('count', 1), min: 1, max: 100, required: true })}
                ${field('Shelf location', 'location', { value: v('location'), hint: 'For example A3 or "Form 2 Science". Used for shelf checks.' })}
                ${selectField(
                  'Condition',
                  'condition',
                  CONDITIONS.map((c) => [c, c[0]!.toUpperCase() + c.slice(1)]),
                  v('condition', 'new'),
                )}
                ${field('Price per copy (KES)', 'price', { value: v('price'), inputmode: 'numeric', hint: 'Used as the replacement cost if a copy is lost. Optional.' })}
              </div>`
          : ''
      }
      <div class="actions mt4">
        <button class="btn lg" type="submit">
          ${o.copies ? 'Add to catalogue' : 'Save changes'}</button
        ><a class="btn ghost lg" href="/catalogue">Cancel</a>
      </div>
    </form>`;
}

function metaFields(b: Partial<Book>, v: (k: string, d?: unknown) => string): Safe {
  return html`<div id="meta-fields" class="form-grid">
    ${field('Title', 'title', { value: v('title', b.title), required: true, autofocus: true })}
    ${field('Author(s)', 'authors', { value: v('authors', b.authors), hint: 'Separate several authors with semicolons.' })}
    ${field('Publisher', 'publisher', { value: v('publisher', b.publisher) })}
    ${field('Year', 'year', { type: 'number', value: v('year', b.year), min: 1400, max: 2100 })}
    ${field('Subjects', 'subjects', { value: v('subjects', b.subjects), hint: 'Separate with semicolons: Fiction; Kenya.' })}
    ${field('Language', 'language', { value: v('language', b.language ?? 'English') })}
  </div>`;
}

export function registerCatalogueRoutes(app: FastifyInstance): void {
  const { db, metadata } = app.deps;
  const flash = (reply: FastifyReply, kind: 'ok' | 'warn' | 'error' | 'info', msg: string) =>
    app.flash(reply, kind, msg);

  function bookInput(b: Body) {
    const year = str(b, 'year', 6);
    return {
      title: str(b, 'title', 300),
      authors: str(b, 'authors', 300),
      isbn: str(b, 'isbn', 30),
      publisher: str(b, 'publisher', 200),
      year: year ? Number(year) : null,
      subjects: str(b, 'subjects', 300),
      language: str(b, 'language', 40),
      description: str(b, 'description', 2000),
    };
  }

  // ---- Search / browse ---------------------------------------------------------------------------------
  app.get('/catalogue', { preHandler: app.guard('catalogue.view') }, async (req, reply) => {
    const q = str(asBody(req.query), 'q', 120);
    const offset = Math.max(0, int(asBody(req.query), 'offset') ?? 0);
    let hits: SearchHit[];
    let mode = 'browse';
    let corrected: string | null = null;
    let more = false;
    if (q) {
      const r = searchBooks(db, q, 50);
      hits = r.hits;
      mode = r.mode;
      corrected = r.corrected;
    } else {
      hits = browseBooks(db, PAGE + 1, offset);
      more = hits.length > PAGE;
      hits = hits.slice(0, PAGE);
    }
    const fragment = resultsTable(hits, { corrected, q, mode, offset, more });
    if (req.headers['hx-request'] && req.headers['hx-target'] === 'results')
      return reply.type('text/html; charset=utf-8').send(fragment.value);
    const canEdit = can(req.user!.role, 'catalogue.edit');
    const body = html` ${pageHead('Catalogue', {
        actions: canEdit
          ? html`<a class="btn" href="/catalogue/new">${icons.plus} Add a book</a
              ><a class="btn secondary" href="/catalogue/import">${icons.upload} Import CSV</a
              ><a class="btn secondary" href="/catalogue/export.csv"
                >${icons.download} Export CSV</a
              >`
          : html``,
      })}
      <form method="get" action="/catalogue" role="search" class="card">
        <label for="q" class="sr-only">Search title, author, subject or ISBN</label>
        <div class="scan-input">
          <input
            id="q"
            name="q"
            type="search"
            value="${q}"
            placeholder="Search title, author, subject or ISBN"
            autocomplete="off"
            autofocus
            hx-get="/catalogue"
            hx-trigger="input changed delay:250ms, search"
            hx-target="#results"
            hx-swap="outerHTML"
            hx-push-url="true"
          />
          <button class="btn lg" type="submit">${icons.search} Search</button>
        </div>
        <div class="hint">
          Misspelt a word? It still finds the book. Paste or scan an ISBN to jump straight to it.
        </div>
      </form>
      <div class="mt4">${fragment}</div>`;
    return app.view(req, reply, { title: 'Catalogue', active: 'catalogue', body });
  });

  // ---- ISBN check and optional lookup -----------------------------------------------------------------
  app.get(
    '/catalogue/isbn-check',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const raw_ = str(asBody(req.query), 'isbn', 30);
      let out: Safe;
      if (!raw_) out = html`<div id="isbn-msg" class="field-msg" role="status"></div>`;
      else {
        const r = parseIsbn(raw_);
        if (!r.ok)
          out = html`<div id="isbn-msg" class="field-msg bad" role="status">${r.reason}</div>`;
        else {
          const existing = get<{ id: number; title: string }>(
            db,
            'SELECT id, title FROM books WHERE isbn13 = ?',
            r.isbn13,
          );
          out = existing
            ? html`<div id="isbn-msg" class="field-msg bad" role="status">
                Already catalogued as <a href="/catalogue/${existing.id}">${existing.title}</a>. Add
                a copy there instead.
              </div>`
            : html`<div id="isbn-msg" class="field-msg ok" role="status">
                Valid ISBN-13: ${r.isbn13}
              </div>`;
        }
      }
      return reply.type('text/html; charset=utf-8').send(out.value);
    },
  );

  app.post('/catalogue/lookup', { preHandler: app.guard('catalogue.edit') }, async (req, reply) => {
    const isbn = parseIsbn(str(asBody(req.body), 'isbn', 30));
    const v = (_k: string, d: unknown = '') => String(d ?? '');
    if (!metadata.enabled || !isbn.ok)
      return reply.type('text/html; charset=utf-8').send(metaFields({}, v).value);
    const found = await metadata.lookupByIsbn(isbn.isbn13);
    const fields = found
      ? metaFields(
          {
            title: found.title,
            authors: found.authors,
            publisher: found.publisher,
            year: found.year,
            subjects: found.subjects,
            language: found.language || 'English',
          },
          v,
        )
      : metaFields({}, v);
    return reply.type('text/html; charset=utf-8').send(fields.value);
  });

  // ---- Create -------------------------------------------------------------------------------------------
  app.get('/catalogue/new', { preHandler: app.guard('catalogue.edit') }, async (req, reply) =>
    app.view(req, reply, {
      title: 'Add a book',
      active: 'catalogue',
      body: html`${pageHead('Add a book', { crumbs: html`<a href="/catalogue">Catalogue</a>` })}${bookForm('/catalogue/new', {}, { copies: true, metadataEnabled: metadata.enabled })}`,
    }),
  );

  app.post('/catalogue/new', { preHandler: app.guard('catalogue.edit') }, async (req, reply) => {
    const b = asBody(req.body);
    const ctx = req.ctx();
    try {
      const priceRaw = str(b, 'price', 12);
      const price = priceRaw ? parseKes(priceRaw) : null;
      if (priceRaw && price === null)
        throw new RuleError('price_invalid', 'Price must be a whole number of shillings.');
      const count = int(b, 'count') ?? 1;
      const condition = (CONDITIONS as string[]).includes(str(b, 'condition'))
        ? (str(b, 'condition') as Condition)
        : 'new';
      const bookId = createBook(ctx, bookInput(b));
      addCopies(ctx, bookId, {
        count,
        location: str(b, 'location', 60),
        condition,
        priceKes: price,
      });
      flash(
        reply,
        'ok',
        `Added ${count} cop${count === 1 ? 'y' : 'ies'}. Print the labels and stick them on.`,
      );
      return reply.redirect(`/catalogue/${bookId}`);
    } catch (err) {
      if (!(err instanceof RuleError)) throw err;
      return app.view(req, reply, {
        title: 'Add a book',
        active: 'catalogue',
        status: 422,
        body: html`${pageHead('Add a book')}${bookForm('/catalogue/new', {}, { copies: true, metadataEnabled: metadata.enabled, error: err.message, values: b })}`,
      });
    }
  });

  // ---- Import / export ---------------------------------------------------------------------------------
  const importPage = (
    req: FastifyRequest,
    reply: FastifyReply,
    extra: Safe = html``,
    status = 200,
  ) =>
    app.view(req, reply, {
      title: 'Import books',
      active: 'catalogue',
      status,
      body: html`${pageHead('Import books from CSV', { crumbs: html`<a href="/catalogue">Catalogue</a>` })}
        ${extra}
        <form class="card" method="post" action="/catalogue/import" enctype="multipart/form-data">
          <h2>Choose a file</h2>
          <p>
            Columns: <span class="mono">${EXPORT_HEADERS.join(', ')}</span>. Only
            <strong>title</strong> is required. A book whose ISBN is already in the catalogue gets
            extra copies instead of a duplicate.
          </p>
          <div class="field">
            <label for="file">CSV file (up to 2 MB, 5000 rows)</label
            ><input id="file" name="file" type="file" accept=".csv,text/csv" required />
          </div>
          <p class="hint">
            You will see a preview first. Nothing is saved until you confirm.
            <a href="/catalogue/import/template.csv">Download a template</a>.
          </p>
          <button class="btn lg" type="submit">${icons.upload} Preview import</button>
        </form>`,
    });

  app.get('/catalogue/import', { preHandler: app.guard('catalogue.import') }, async (req, reply) =>
    importPage(req, reply),
  );

  app.get(
    '/catalogue/import/template.csv',
    { preHandler: app.guard('catalogue.import') },
    async (_req, reply) =>
      reply
        .header('Content-Disposition', 'attachment; filename="maktaba-import-template.csv"')
        .type('text/csv; charset=utf-8')
        .send(
          `${EXPORT_HEADERS.join(',')}\r\nThe River and the Source,Margaret Ogola,,Focus Publishers,1994,Fiction; Kenya,2,A1,good,650\r\n`,
        ),
  );

  function reportView(report: ImportReport, csv: string, filename: string): Safe {
    return html` <section class="card" aria-live="polite">
      <h2>${report.committed ? 'Import finished' : 'Preview: nothing has been saved yet'}</h2>
      <p>
        <strong>${filename}</strong>: ${report.totalRows} row${report.totalRows === 1 ? '' : 's'}
        read.
        <span class="pill ok">${report.totalRows - report.failedRows} good</span>
        <span class="pill ${report.failedRows ? 'bad' : ''}"
          >${report.failedRows} with problems</span
        >
        <span class="pill info"
          >${report.created} new title${report.created === 1 ? '' : 's'}, ${report.copiesAdded}
          cop${report.copiesAdded === 1 ? 'y' : 'ies'}</span
        >
      </p>
      ${report.ignoredColumns.length ? html`<p class="muted">Ignored columns: ${report.ignoredColumns.join(', ')}</p>` : ''}
      ${
        report.errors.length
          ? html`<div class="table-wrap">
                <table>
                  <caption class="sr-only">
                    Rows with problems
                  </caption>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Field</th>
                      <th>Problem</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      report.errors.slice(0, 200).map(
                        (e) =>
                          html`<tr>
                            <td class="num">${e.row}</td>
                            <td class="mono">${e.field}</td>
                            <td>${e.message}</td>
                            <td class="mono">${e.value}</td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>
              ${report.errors.length > 200 ? html`<p class="muted">Showing the first 200 of ${report.errors.length} problems. Download the full report.</p>` : ''}`
          : html`<p class="notice ok">${icons.check}<span>Every row is valid.</span></p>`
      }
      ${
        report.committed
          ? html`<p class="mt3"><a class="btn" href="/catalogue">Go to the catalogue</a></p>`
          : html`<form method="post" action="/catalogue/import" class="actions mt3" data-once>
              <input type="hidden" name="csv" value="${csv}" /><input
                type="hidden"
                name="filename"
                value="${filename}"
              />
              <button
                class="btn lg"
                type="submit"
                name="intent"
                value="commit"
                ${report.totalRows - report.failedRows === 0 ? 'disabled' : ''}
              >
                Import ${report.totalRows - report.failedRows} good
                row${report.totalRows - report.failedRows === 1 ? '' : 's'}
              </button>
              ${report.errors.length ? html`<button class="btn secondary lg" type="submit" name="intent" value="errors">${icons.download} Download problem report</button>` : ''}
              <a class="btn ghost lg" href="/catalogue/import">Start again</a>
            </form>`
      }
    </section>`;
  }

  app.post(
    '/catalogue/import',
    { preHandler: app.guard('catalogue.import') },
    async (req, reply) => {
      let csv = '';
      let filename = 'upload.csv';
      let intent = 'preview';
      if (req.isMultipart()) {
        const file = await req.file();
        if (file) {
          filename = file.filename.slice(0, 80);
          csv = (await file.toBuffer()).toString('utf8');
        }
      } else {
        const b = asBody(req.body);
        csv = typeof b.csv === 'string' ? b.csv : '';
        filename = str(b, 'filename', 80) || filename;
        intent = str(b, 'intent', 10) || 'preview';
      }
      try {
        const report = importBooksCsv(req.ctx(), csv, { commit: intent === 'commit' });
        if (intent === 'errors') {
          return reply
            .header('Content-Disposition', 'attachment; filename="maktaba-import-problems.csv"')
            .type('text/csv; charset=utf-8')
            .send(errorReportCsv(report));
        }
        return importPage(req, reply, reportView(report, csv, filename));
      } catch (err) {
        if (err instanceof RuleError)
          return importPage(
            req,
            reply,
            html`<div class="notice error" role="alert">
              ${icons.alert}
              <div>${err.message}</div>
            </div>`,
            422,
          );
        throw err;
      }
    },
  );

  app.get(
    '/catalogue/export.csv',
    { preHandler: app.guard('catalogue.view') },
    async (_req, reply) =>
      reply
        .header('Content-Disposition', 'attachment; filename="maktaba-catalogue.csv"')
        .type('text/csv; charset=utf-8')
        .send(exportCatalogueCsv(db)),
  );

  // ---- Labels ---------------------------------------------------------------------------------------------
  app.get('/catalogue/labels', { preHandler: app.guard('catalogue.edit') }, async (req, reply) => {
    const q = asBody(req.query);
    const bookId = id(str(q, 'book', 12));
    const location = str(q, 'location', 60);
    const rows = bookId
      ? all<{ barcode: string; accession_no: string; title: string; location: string }>(
          db,
          "SELECT c.barcode, c.accession_no, b.title, c.location FROM copies c JOIN books b ON b.id = c.book_id WHERE c.book_id = ? AND c.status <> 'withdrawn' ORDER BY c.id",
          bookId,
        )
      : all<{ barcode: string; accession_no: string; title: string; location: string }>(
          db,
          "SELECT c.barcode, c.accession_no, b.title, c.location FROM copies c JOIN books b ON b.id = c.book_id WHERE (? = '' OR c.location = ?) AND c.status <> 'withdrawn' ORDER BY c.id DESC LIMIT 120",
          location,
          location,
        );
    const body = html`${pageHead('Book labels', { actions: html`<button class="btn" type="button" data-print>${icons.print} Print</button>` })}
      <p class="no-print muted">
        Print on sticky labels or plain paper and cut. The QR code and the code beneath it are what
        the desk scanner reads.
      </p>
      <div class="labels-sheet">
        ${join(
          rows.map(
            (r) =>
              html`<div class="label-tag">
                ${raw(qrSvg(r.barcode, `Label ${r.barcode}`))}
                <div>
                  <strong class="mono">${r.barcode}</strong
                  >${r.accession_no}<br />${r.title.length > 38 ? `${r.title.slice(0, 37)}…` : r.title}<br />${r.location}
                </div>
              </div>`,
          ),
        )}
      </div>`;
    return app.view(req, reply, { title: 'Labels', active: 'catalogue', body });
  });

  // ---- Book page -------------------------------------------------------------------------------------------
  app.get('/catalogue/:id', { preHandler: app.guard('catalogue.view') }, async (req, reply) => {
    const bookId = id((req.params as Record<string, string>).id);
    const book = bookId ? getBook(db, bookId) : undefined;
    if (!book)
      return app.view(req, reply, {
        title: 'Not found',
        status: 404,
        body: html`<h1>Book not found</h1>
          <p><a href="/catalogue">Back to the catalogue</a></p>`,
      });
    const role = req.user!.role;
    const copies = listCopies(db, book.id);
    const av = availability(db, book.id);
    const queue = listBookReservations(db, book.id);
    const history = copyLoanHistory(db, book.id, 10);
    const canEdit = can(role, 'catalogue.edit');
    const body = html` ${pageHead(book.title, {
        crumbs: html`<a href="/catalogue">Catalogue</a>`,
        actions: canEdit
          ? html`<a class="btn secondary" href="/catalogue/${book.id}/edit">Edit details</a
              ><a class="btn secondary" href="/catalogue/labels?book=${book.id}"
                >${icons.print} Labels</a
              >`
          : html``,
      })}
      <div class="grid cols-2">
        <section class="card">
          <dl class="kv">
            <dt>Author(s)</dt>
            <dd>${book.authors || '-'}</dd>
            <dt>ISBN</dt>
            <dd class="mono">${book.isbn13 ?? '-'}</dd>
            <dt>Publisher</dt>
            <dd>${book.publisher || '-'}${book.year ? `, ${book.year}` : ''}</dd>
            <dt>Subjects</dt>
            <dd>${book.subjects || '-'}</dd>
            <dt>Language</dt>
            <dd>${book.language}</dd>
            <dt>Availability</dt>
            <dd>${availabilityPill(av.available, av.copies)}</dd>
          </dl>
        </section>
        <section class="card">
          <h2>Reservations</h2>
          ${
            queue.length
              ? html`<ol>
                  ${join(
                    queue.map(
                      (r) =>
                        html`<li>
                          <a href="/members/${r.member_id}">${r.member_name}</a>
                          ${r.class_name ? `(${r.class_name})` : ''}
                          ${r.status === 'ready' ? html`<span class="pill ok">ready until ${r.ready_until ? formatShort(r.ready_until) : ''}</span>` : html`<span class="pill">waiting</span>`}
                          <form
                            class="plain"
                            method="post"
                            action="/catalogue/${book.id}/reservations/${r.id}/cancel"
                          >
                            <button class="btn ghost sm" type="submit">Cancel</button>
                          </form>
                        </li>`,
                    ),
                  )}
                </ol>`
              : html`<p class="muted">Nobody is waiting for this title.</p>`
          }
          ${
            av.available === 0 && av.copies > 0 && can(role, 'reservations.manage')
              ? html`<form
                  method="post"
                  action="/catalogue/${book.id}/reserve"
                  class="inline-form"
                  data-once
                >
                  <div class="field">
                    <label for="rm">Reserve for (member number, card or name)</label
                    ><input id="rm" name="member" type="text" required autocomplete="off" />
                  </div>
                  <button class="btn" type="submit">Reserve</button>
                </form>`
              : av.available > 0
                ? html`<p class="hint">A copy is on the shelf, so there is nothing to reserve.</p>`
                : ''
          }
        </section>
      </div>
      <section class="card mt4">
        <h2>Copies</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Accession</th>
                <th>Barcode</th>
                <th>Condition</th>
                <th>Location</th>
                <th>Status</th>
                ${canEdit ? html`<th></th>` : ''}
              </tr>
            </thead>
            <tbody>
              ${join(
                copies.map(
                  (c) =>
                    html`<tr>
                      <td class="mono">${c.accession_no}</td>
                      <td class="mono">${c.barcode}</td>
                      <td>${c.condition}</td>
                      <td>${c.location || '-'}</td>
                      <td>${copyStatusPill(c.status)}</td>
                      ${
                        canEdit
                          ? html`<td class="right">
                              <details>
                                <summary>Manage</summary>
                                <form
                                  method="post"
                                  action="/catalogue/copies/${c.id}"
                                  class="inline-form mt3"
                                  data-once
                                >
                                  <div class="field">
                                    <label for="loc-${c.id}">Location</label
                                    ><input
                                      id="loc-${c.id}"
                                      name="location"
                                      type="text"
                                      value="${c.location}"
                                    />
                                  </div>
                                  <div class="field">
                                    <label for="cond-${c.id}">Condition</label
                                    ><select id="cond-${c.id}" name="condition">
                                      ${join(CONDITIONS.map((x) => html`<option ${x === c.condition ? 'selected' : ''}>${x}</option>`))}
                                    </select>
                                  </div>
                                  <button class="btn secondary sm" type="submit">Save</button>
                                </form>
                                ${c.status === 'lost' ? html`<form method="post" action="/catalogue/copies/${c.id}/recover" class="mt3" data-once><button class="btn sm" type="submit">It was found: restore to shelf</button></form>` : ''}
                                ${
                                  c.status === 'available' || c.status === 'lost'
                                    ? html`<form
                                        method="post"
                                        action="/catalogue/copies/${c.id}/withdraw"
                                        class="inline-form mt3"
                                        data-once
                                      >
                                        <div class="field">
                                          <label for="why-${c.id}">Reason to withdraw</label
                                          ><input id="why-${c.id}" name="reason" required />
                                        </div>
                                        <button class="btn danger sm" type="submit">
                                          Withdraw
                                        </button>
                                      </form>`
                                    : ''
                                }
                              </details>
                            </td>`
                          : ''
                      }
                    </tr>`,
                ),
              )}
            </tbody>
          </table>
        </div>
        ${
          canEdit
            ? html`<form
                method="post"
                action="/catalogue/${book.id}/copies"
                class="inline-form mt4"
                data-once
              >
                <div class="field">
                  <label for="n">Add copies</label
                  ><input id="n" name="count" type="number" min="1" max="100" value="1" />
                </div>
                <div class="field">
                  <label for="l">Location</label
                  ><input
                    id="l"
                    name="location"
                    type="text"
                    value="${copies.find((c) => c.location)?.location ?? ''}"
                  />
                </div>
                <button class="btn secondary" type="submit">${icons.plus} Add</button>
              </form>`
            : ''
        }
      </section>
      <section class="card mt4">
        <h2>Recent loans</h2>
        ${
          history.length
            ? html`<div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Borrower</th>
                      <th>Copy</th>
                      <th>Lent</th>
                      <th>Due</th>
                      <th>Returned</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${join(
                      history.map(
                        (h) =>
                          html`<tr>
                            <td>
                              <a href="/members/${h.member_id}">${h.member_name}</a>
                              <span class="muted">${h.class_name}</span>
                            </td>
                            <td class="mono">${h.barcode}</td>
                            <td class="num">${h.loaned_on}</td>
                            <td class="num">${h.due_on}</td>
                            <td class="num">
                              ${h.status === 'open' ? html`<span class="pill info">out</span>` : h.status === 'lost' ? html`<span class="pill bad">lost</span>` : h.returned_on}
                            </td>
                          </tr>`,
                      ),
                    )}
                  </tbody>
                </table>
              </div>`
            : html`<p class="muted">Never borrowed yet.</p>`
        }
      </section>`;
    return app.view(req, reply, { title: book.title, active: 'catalogue', body });
  });

  // ---- Edit -------------------------------------------------------------------------------------------------
  app.get(
    '/catalogue/:id/edit',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const bookId = id((req.params as Record<string, string>).id);
      const book = bookId ? getBook(db, bookId) : undefined;
      if (!book) return reply.redirect('/catalogue');
      return app.view(req, reply, {
        title: `Edit ${book.title}`,
        active: 'catalogue',
        body: html`${pageHead('Edit details', { crumbs: html`<a href="/catalogue/${book.id}">${book.title}</a>` })}${bookForm(`/catalogue/${book.id}/edit`, book, { metadataEnabled: false })}`,
      });
    },
  );

  app.post(
    '/catalogue/:id/edit',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const bookId = id((req.params as Record<string, string>).id);
      const b = asBody(req.body);
      if (!bookId) return reply.redirect('/catalogue');
      try {
        updateBook(req.ctx(), bookId, bookInput(b));
        flash(reply, 'ok', 'Details saved.');
        return reply.redirect(`/catalogue/${bookId}`);
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        return app.view(req, reply, {
          title: 'Edit book',
          active: 'catalogue',
          status: 422,
          body: html`${pageHead('Edit details')}${bookForm(`/catalogue/${bookId}/edit`, getBook(db, bookId) ?? {}, { metadataEnabled: false, error: err.message, values: b })}`,
        });
      }
    },
  );

  // ---- Copies and reservations ---------------------------------------------------------------------------
  const back = (reply: FastifyReply, bookId: number) => reply.redirect(`/catalogue/${bookId}`);

  app.post(
    '/catalogue/:id/copies',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const bookId = id((req.params as Record<string, string>).id) ?? 0;
      const b = asBody(req.body);
      const n = int(b, 'count') ?? 1;
      addCopies(req.ctx(), bookId, {
        count: n,
        location: str(b, 'location', 60),
        condition: 'new',
      });
      flash(reply, 'ok', `Added ${n} cop${n === 1 ? 'y' : 'ies'}.`);
      return back(reply, bookId);
    },
  );

  app.post(
    '/catalogue/copies/:cid',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const copy = getCopy(db, id((req.params as Record<string, string>).cid) ?? 0);
      if (!copy) return reply.redirect('/catalogue');
      const b = asBody(req.body);
      updateCopy(req.ctx(), copy.id, {
        condition: str(b, 'condition') as Condition,
        location: str(b, 'location', 60),
      });
      flash(reply, 'ok', `Updated ${copy.barcode}.`);
      return back(reply, copy.book_id);
    },
  );

  app.post(
    '/catalogue/copies/:cid/withdraw',
    { preHandler: app.guard('catalogue.edit') },
    async (req, reply) => {
      const copy = getCopy(db, id((req.params as Record<string, string>).cid) ?? 0);
      if (!copy) return reply.redirect('/catalogue');
      withdrawCopy(req.ctx(), copy.id, str(asBody(req.body), 'reason', 200));
      flash(reply, 'ok', `${copy.barcode} withdrawn from circulation.`);
      return back(reply, copy.book_id);
    },
  );

  app.post(
    '/catalogue/copies/:cid/recover',
    { preHandler: app.guard('lost.mark') },
    async (req, reply) => {
      const copy = getCopy(db, id((req.params as Record<string, string>).cid) ?? 0);
      if (!copy) return reply.redirect('/catalogue');
      const r = recoverLost(req.ctx(), copy.id);
      flash(
        reply,
        'ok',
        `${copy.barcode} is back on the shelf. KES ${r.waivedKes} of the replacement charge was waived${r.refundDueKes ? `; KES ${r.refundDueKes} was already paid and needs refunding by hand` : ''}.`,
      );
      return back(reply, copy.book_id);
    },
  );

  app.post(
    '/catalogue/:id/reserve',
    { preHandler: app.guard('reservations.manage') },
    async (req, reply) => {
      const bookId = id((req.params as Record<string, string>).id) ?? 0;
      try {
        const m = resolveMember(db, str(asBody(req.body), 'member', 80));
        reserve(req.ctx(), bookId, m.id);
        flash(reply, 'ok', `Reserved for ${m.name}. They are in the queue.`);
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return back(reply, bookId);
    },
  );

  app.post(
    '/catalogue/:id/reservations/:rid/cancel',
    { preHandler: app.guard('reservations.manage') },
    async (req, reply) => {
      const p = req.params as Record<string, string>;
      try {
        cancelReservation(req.ctx(), id(p.rid) ?? 0);
        flash(reply, 'ok', 'Reservation cancelled.');
      } catch (err) {
        if (!(err instanceof RuleError)) throw err;
        flash(reply, 'error', err.message);
      }
      return back(reply, id(p.id) ?? 0);
    },
  );
}
