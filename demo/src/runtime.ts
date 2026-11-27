/**
 * Runs the real Maktaba app (src/web/app.ts and everything under it) inside the service worker:
 * SQLite in WebAssembly holds the data, the in-page router stands in for the Fastify server,
 * and the page's requests are answered from here instead of from a network server.
 */
import init from '@sqlite.org/sqlite-wasm';
import type { Clock, Config } from '../../src/config.ts';
import { migrate, get, type Db } from '../../src/db/index.ts';
import {
  createSession,
  destroySession,
  purgeExpiredSessions,
  sessionUser,
} from '../../src/domain/auth.ts';
import { SYSTEM_ACTOR } from '../../src/domain/context.ts';
import { addDays, isIsoDate } from '../../src/domain/dates.ts';
import { expireHolds } from '../../src/domain/reservations.ts';
import { DisabledMetadataAdapter } from '../../src/metadata/adapter.ts';
import { SESSION_COOKIE, parseCookies } from '../../src/web/cookies.ts';
import { buildApp } from '../../src/web/app.ts';
import { demoBar, deskSimulator, headTags, type ChromeCtx } from './chrome.ts';
import type { FastifyLike, RawRequest, RawResponse } from './shims/fastify.ts';
import { DatabaseSync, useSqlite } from './shims/node-sqlite.ts';
import { DATE_MAX, DATE_MIN, DEFAULT_DATE } from './samples.ts';
import { prefixHtml, prefixUrl, safeNext, URL_HEADERS } from './rewrite.ts';
import { kvClear, kvGet, kvSet } from './store.ts';

export interface Env {
  /** URL prefix of the app, for example /maktaba/app */
  base: string;
  /** URL prefix of the demo's own files, for example /maktaba/demo */
  assets: string;
  /** URL of the landing page */
  site: string;
  /** Identifies the bundled sample database; a saved database from a different one is dropped. */
  seedId: string;
  loadAsset(name: string): Promise<ArrayBuffer>;
}

interface State {
  seedId: string;
  date: string;
  /** Sign the visitor in as the librarian on first use, until they sign out on purpose. */
  autologin: boolean;
  /** Cookie jar: the browser will not let a service worker read or set cookies, so the app's cookies live here. */
  jar: Record<string, string>;
}

const NO_BODY = new Set([101, 204, 205, 304]);

export class Runtime {
  readonly env: Env;
  #db!: DatabaseSync;
  #app!: FastifyLike;
  #state!: State;
  #saving: Promise<void> | null = null;
  #saveQueued = false;

  private constructor(env: Env) {
    this.env = env;
  }

  static async start(env: Env): Promise<Runtime> {
    const rt = new Runtime(env);
    // The package's typings omit the options argument that the Emscripten loader accepts.
    const start = init as unknown as (opts: { wasmBinary: ArrayBuffer }) => ReturnType<typeof init>;
    const sqlite = await start({ wasmBinary: await env.loadAsset('sqlite3.wasm') });
    useSqlite(sqlite);
    const saved = await kvGet<State>('state');
    const bytes = (await kvGet<Uint8Array>('db')) ?? undefined;
    if (saved && bytes && saved.seedId === env.seedId) {
      rt.#state = saved;
      await rt.#open(bytes);
    } else {
      await rt.#fresh();
    }
    return rt;
  }

  get #clock(): Clock {
    return {
      today: () => this.#state.date,
      timestamp: () => `${this.#state.date}T${new Date().toISOString().slice(11)}`,
    };
  }

  async #fresh(): Promise<void> {
    this.#state = { seedId: this.env.seedId, date: DEFAULT_DATE, autologin: true, jar: {} };
    await kvClear();
    await this.#open(new Uint8Array(await this.env.loadAsset('seed.db')));
    await this.#save();
  }

  async #open(bytes: Uint8Array): Promise<void> {
    this.#db?.close();
    this.#db = new DatabaseSync(':memory:', bytes);
    this.#db.exec('PRAGMA foreign_keys = ON');
    migrate(this.#db as unknown as Db);
    const config: Config = {
      port: 0,
      host: 'demo',
      dbPath: ':memory:',
      secureCookies: false,
      metadataMode: 'off',
      // Truthy, so pages say "demo clock"; the clock itself follows the simulated date.
      todayOverride: this.#state.date,
    };
    this.#app = (await buildApp({
      db: this.#db as unknown as Db,
      config,
      clock: this.#clock,
      metadata: new DisabledMetadataAdapter(),
    })) as unknown as FastifyLike;
    this.#sweep();
  }

  #sweep(): void {
    const db = this.#db as unknown as Db;
    expireHolds({
      db,
      today: this.#state.date,
      now: this.#clock.timestamp(),
      actor: SYSTEM_ACTOR,
    });
    purgeExpiredSessions(db);
  }

  async #save(): Promise<void> {
    await kvSet('db', this.#db.serialize());
    await kvSet('state', this.#state);
  }

  /** Saves after a change; calls that arrive while a save is running are folded into one more save. */
  saveSoon(): Promise<void> {
    if (this.#saving) {
      this.#saveQueued = true;
      return this.#saving;
    }
    this.#saving = (async () => {
      try {
        do {
          this.#saveQueued = false;
          await this.#save();
        } while (this.#saveQueued);
      } finally {
        this.#saving = null;
      }
    })();
    return this.#saving;
  }

  // ---- Cookies ----------------------------------------------------------------------------------------

  #cookieHeader(): string {
    return Object.entries(this.#state.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  #takeCookies(setCookie: string | string[] | undefined): void {
    if (!setCookie) return;
    for (const line of Array.isArray(setCookie) ? setCookie : [setCookie]) {
      const [pair = '', ...attrs] = line.split(';');
      const i = pair.indexOf('=');
      if (i < 0) continue;
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      const maxAge = attrs.map((a) => a.trim().toLowerCase()).find((a) => a.startsWith('max-age='));
      if (maxAge !== undefined && Number(maxAge.slice(8)) <= 0) delete this.#state.jar[name];
      else this.#state.jar[name] = value;
    }
  }

  #currentUsername(): string | null {
    const token = parseCookies(this.#cookieHeader())[SESSION_COOKIE];
    if (!token) return null;
    return sessionUser(this.#db as unknown as Db, token)?.username ?? null;
  }

  // ---- Requests ---------------------------------------------------------------------------------------

  /** Answers one request for a page of the app. `rel` is the path and query with the demo base removed. */
  async respond(request: Request, rel: string): Promise<{ response: Response; changed: boolean }> {
    const before = this.#db.totalChanges();
    const path = rel.split('?')[0] as string;
    let response: Response;
    if (path.startsWith('/__demo/')) response = await this.#demo(request, path.slice(8));
    else response = await this.#appRequest(request, rel);
    const changed = this.#db.totalChanges() !== before || path.startsWith('/__demo/');
    return { response, changed };
  }

  #signIn(username: string): boolean {
    const db = this.#db as unknown as Db;
    const user = get<{ id: number }>(
      db,
      'SELECT id FROM users WHERE username = ? AND active = 1',
      username,
    );
    if (!user) return false;
    const old = parseCookies(this.#cookieHeader())[SESSION_COOKIE];
    if (old) destroySession(db, old);
    this.#state.jar[SESSION_COOKIE] = encodeURIComponent(createSession(db, user.id));
    return true;
  }

  async #appRequest(request: Request, rel: string): Promise<Response> {
    const path = rel.split('?')[0];
    const page = request.method === 'GET' && !request.headers.has('hx-request');
    // First visit: be signed in as the librarian so every link on the landing page goes straight to its page.
    if (this.#state.autologin && page && path !== '/login' && !this.#currentUsername())
      this.#signIn('librarian');
    const ct = request.headers.get('content-type') ?? '';
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => (headers[k] = v));
    headers.host = new URL(request.url).host;
    headers['sec-fetch-site'] = 'same-origin';
    headers.cookie = this.#cookieHeader();
    const isForm = request.method !== 'GET' && request.method !== 'HEAD';
    const raw: RawRequest = {
      method: request.method,
      url: rel,
      headers,
      text: isForm && !ct.startsWith('multipart/') ? await request.text() : null,
      form: isForm && ct.startsWith('multipart/') ? await request.formData() : null,
    };
    const out = await this.#app.handle(raw);
    this.#takeCookies(out.headers['set-cookie']);
    // Signing out is deliberate: from then on the sign-in page is shown until a role is picked or the demo reset.
    if (path === '/logout' && request.method === 'POST') this.#state.autologin = false;
    return this.#toResponse(out, rel, request.headers.has('hx-request'));
  }

  #toResponse(out: RawResponse, rel: string, partial: boolean): Response {
    const { base } = this.env;
    const headers = new Headers();
    for (const [k, v] of Object.entries(out.headers)) {
      if (k === 'set-cookie') continue;
      const value = Array.isArray(v) ? v.join(', ') : v;
      headers.set(k, URL_HEADERS.includes(k) ? prefixUrl(value, base) : value);
    }
    let body: string | Uint8Array | null = out.body;
    if (typeof body === 'string' && (headers.get('content-type') ?? '').startsWith('text/html')) {
      body = partial ? prefixHtml(body, base) : this.#decorate(body, rel);
    }
    if (NO_BODY.has(out.status) || (out.status >= 300 && out.status < 400)) body = null;
    return new Response(body as BodyInit | null, { status: out.status, headers });
  }

  #chromeCtx(rel: string): ChromeCtx {
    return {
      base: this.env.base,
      assets: this.env.assets,
      site: this.env.site,
      date: this.#state.date,
      username: this.#currentUsername(),
      path: rel,
    };
  }

  /** Adds the demo banner (and the scanner simulator on the desk) to a full page. */
  #decorate(html: string, rel: string): string {
    const c = this.#chromeCtx(rel);
    let out = prefixHtml(html, this.env.base);
    out = out.replace('</head>', () => `${headTags(c)}</head>`);
    out = out.replace(/(<a class="skip-link"[^>]*>[^<]*<\/a>)/, (m) => `${m}${demoBar(c)}`);
    if (rel.split('?')[0] === '/desk') {
      out = out.replace(
        /(aria-label="Scan">[\s\S]*?<\/section>)/,
        (m) => `${m}${deskSimulator(this.#db as unknown as Db)}`,
      );
    }
    return out;
  }

  // ---- Demo-only endpoints ----------------------------------------------------------------------------

  async #demo(request: Request, name: string): Promise<Response> {
    const { base } = this.env;
    const go = (to: string) =>
      new Response(null, { status: 303, headers: { location: prefixUrl(safeNext(to), base) } });
    if (name === 'ping')
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    const form = new URLSearchParams(await request.text());
    const next = form.get('next') ?? '/';

    if (name === 'date') {
      let date = form.get('date') ?? this.#state.date;
      if (form.get('use') === 'jump') date = form.get('jump') ?? date;
      const step = Number(form.get('step') ?? '');
      if (Number.isInteger(step) && step !== 0) date = addDays(this.#state.date, step);
      if (!isIsoDate(date)) date = this.#state.date;
      // The sample data ends on DATE_MIN and the sample calendar on DATE_MAX, so the clock stays between them.
      date = date < DATE_MIN ? DATE_MIN : date > DATE_MAX ? DATE_MAX : date;
      this.#state.date = date;
      this.#sweep();
      return go(next);
    }

    if (name === 'role') {
      const username = form.get('role') ?? '';
      if (!this.#signIn(username)) return go('/');
      this.#state.autologin = true;
      return go(username === 'assistant' ? '/desk' : '/');
    }

    if (name === 'reset') {
      const username = this.#currentUsername() ?? 'librarian';
      await this.#fresh();
      this.#signIn(username);
      return go('/');
    }
    return new Response('Not found', { status: 404 });
  }
}
