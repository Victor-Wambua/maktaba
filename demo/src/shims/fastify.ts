/**
 * A small in-page router with the slice of Fastify's API that Maktaba's `src/web` code uses: routes with
 * `:param` segments, `preHandler`, `onRequest` hooks, `decorate`/`decorateRequest`, error and not-found
 * handlers, and the request and reply methods the routes call. It exists so the real route handlers, page
 * templates and security hooks run unchanged without a Node HTTP server. It is not a general Fastify.
 */
import { Buffer } from 'buffer';

export interface RawRequest {
  method: string;
  /** Path and query string, as the app sees it (no demo base path). */
  url: string;
  headers: Record<string, string>;
  /** Raw body text for urlencoded and JSON requests. */
  text: string | null;
  /** Parsed multipart body, when the request was multipart. */
  form: FormData | null;
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[]>;
  body: string | Uint8Array;
}

type Hook = (req: FastifyReqLike, reply: ReplyLike) => unknown;
type Handler = (req: FastifyReqLike, reply: ReplyLike) => unknown;

export interface FastifyReqLike {
  method: string;
  url: string;
  headers: Record<string, string | undefined>;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  body: unknown;
  ip: string;
  isMultipart(): boolean;
  file(): Promise<UploadedFile | undefined>;
  [extra: string]: unknown;
}

interface UploadedFile {
  filename: string;
  mimetype: string;
  toBuffer(): Promise<Buffer>;
}

interface Route {
  method: string;
  segments: string[];
  preHandlers: Handler[];
  handler: Handler;
}

function parsePairs(pairs: Iterable<[string, string]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null);
  for (const [k, v] of pairs) {
    const prev = out[k];
    if (prev === undefined) out[k] = v;
    else out[k] = Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}

export class ReplyLike {
  statusCode = 200;
  sent = false;
  readonly headers: Record<string, string | string[]> = {};
  payload: string | Uint8Array = '';

  code(n: number): this {
    this.statusCode = n;
    return this;
  }
  status(n: number): this {
    return this.code(n);
  }
  header(name: string, value: string): this {
    const key = name.toLowerCase();
    const prev = this.headers[key];
    // Fastify keeps every Set-Cookie header; for the others the last write wins.
    if (key === 'set-cookie' && prev !== undefined)
      this.headers[key] = [...(Array.isArray(prev) ? prev : [prev]), value];
    else this.headers[key] = value;
    return this;
  }
  getHeader(name: string): string | string[] | undefined {
    return this.headers[name.toLowerCase()];
  }
  type(contentType: string): this {
    return this.header('content-type', contentType);
  }
  redirect(url: string, code = 302): this {
    this.statusCode = code;
    this.header('location', url);
    return this.send('');
  }
  send(payload?: unknown): this {
    if (this.sent) return this;
    this.sent = true;
    if (payload === undefined || payload === null) {
      this.payload = '';
    } else if (typeof payload === 'string') {
      if (!this.headers['content-type']) this.type('text/plain; charset=utf-8');
      this.payload = payload;
    } else if (payload instanceof Uint8Array) {
      if (!this.headers['content-type']) this.type('application/octet-stream');
      this.payload = payload;
    } else {
      if (!this.headers['content-type']) this.type('application/json; charset=utf-8');
      this.payload = JSON.stringify(payload);
    }
    return this;
  }
}

export class FastifyLike {
  [decorated: string]: unknown;
  readonly #routes: Route[] = [];
  readonly #onRequest: Hook[] = [];
  readonly #requestProto: Record<string, unknown> = {};
  #errorHandler: ((err: Error, req: FastifyReqLike, reply: ReplyLike) => unknown) | null = null;
  #notFound: Handler | null = null;

  async register(plugin: (app: FastifyLike, opts: unknown) => unknown, opts?: unknown) {
    await plugin(this, opts);
  }
  decorate(name: string, value: unknown): void {
    this[name] = value;
  }
  decorateRequest(name: string, value: unknown): void {
    this.#requestProto[name] = value;
  }
  addHook(name: string, fn: Hook): void {
    if (name !== 'onRequest') throw new Error(`Unsupported hook: ${name}`);
    this.#onRequest.push(fn);
  }
  setErrorHandler(fn: (err: Error, req: FastifyReqLike, reply: ReplyLike) => unknown): void {
    this.#errorHandler = fn;
  }
  setNotFoundHandler(fn: Handler): void {
    this.#notFound = fn;
  }

  #add(method: string, path: string, a: unknown, b?: unknown): void {
    const handler = (b ?? a) as Handler;
    const opts = (b ? a : {}) as { preHandler?: Handler | Handler[] };
    const pre = opts.preHandler ? ([] as Handler[]).concat(opts.preHandler) : [];
    this.#routes.push({
      method,
      segments: path.split('/').filter(Boolean),
      preHandlers: pre,
      handler,
    });
  }
  get(path: string, a: unknown, b?: unknown): void {
    this.#add('GET', path, a, b);
  }
  post(path: string, a: unknown, b?: unknown): void {
    this.#add('POST', path, a, b);
  }

  #match(
    method: string,
    pathname: string,
  ): { route: Route; params: Record<string, string> } | null {
    const parts = pathname.split('/').filter(Boolean);
    const wantMethod = method === 'HEAD' ? 'GET' : method;
    let best: { route: Route; params: Record<string, string>; rank: string } | null = null;
    for (const route of this.#routes) {
      if (route.method !== wantMethod || route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let rank = '';
      let ok = true;
      for (let i = 0; i < parts.length && ok; i++) {
        const seg = route.segments[i] as string;
        const part = parts[i] as string;
        if (seg.startsWith(':')) {
          rank += '0';
          try {
            params[seg.slice(1)] = decodeURIComponent(part);
          } catch {
            ok = false;
          }
        } else {
          rank += '1';
          ok = seg === part;
        }
      }
      // Like Fastify's router, a fixed segment beats a parameter at the same position, whatever the order of registration.
      if (ok && (best === null || rank > best.rank)) best = { route, params, rank };
    }
    return best;
  }

  #makeRequest(raw: RawRequest): FastifyReqLike {
    const req = Object.create(this.#requestProto) as FastifyReqLike;
    const q = raw.url.indexOf('?');
    const search = q >= 0 ? raw.url.slice(q + 1) : '';
    const ct = (raw.headers['content-type'] ?? '').toLowerCase();
    let body: unknown;
    if (raw.form) body = undefined;
    else if (raw.text !== null && ct.startsWith('application/x-www-form-urlencoded'))
      body = parsePairs(new URLSearchParams(raw.text));
    else if (raw.text !== null && ct.startsWith('application/json') && raw.text)
      body = JSON.parse(raw.text);
    else body = raw.text ?? undefined;
    const form = raw.form;
    Object.assign(req, {
      method: raw.method,
      url: raw.url,
      headers: raw.headers,
      params: {},
      query: parsePairs(new URLSearchParams(search)),
      body,
      ip: '127.0.0.1',
      isMultipart: () => form !== null,
      file: async (): Promise<UploadedFile | undefined> => {
        if (!form) return undefined;
        for (const [, v] of form.entries()) {
          if (typeof v !== 'string') {
            const file = v as File;
            return {
              filename: file.name,
              mimetype: file.type,
              toBuffer: async () => Buffer.from(await file.arrayBuffer()),
            };
          }
        }
        return undefined;
      },
    });
    return req;
  }

  /** Runs one request through hooks, the matching route and the error handlers. */
  async handle(raw: RawRequest): Promise<RawResponse> {
    const req = this.#makeRequest(raw);
    const reply = new ReplyLike();
    try {
      for (const hook of this.#onRequest) {
        await hook(req, reply);
        if (reply.sent) return finish(reply);
      }
      const pathname = raw.url.split('?')[0] as string;
      const hit = this.#match(raw.method, pathname);
      if (!hit) {
        const out = this.#notFound
          ? await this.#notFound(req, reply)
          : reply.code(404).send('Not found');
        if (!reply.sent && out !== undefined && out !== reply) reply.send(out);
        return finish(reply);
      }
      req.params = hit.params;
      for (const pre of hit.route.preHandlers) {
        await pre(req, reply);
        if (reply.sent) return finish(reply);
      }
      const out = await hit.route.handler(req, reply);
      if (!reply.sent && out !== undefined && out !== reply) reply.send(out);
    } catch (err) {
      if (!this.#errorHandler) throw err;
      // A handler may have half-written a reply before throwing; start the error page clean.
      const fresh = new ReplyLike();
      for (const [k, v] of Object.entries(reply.headers))
        if (k === 'set-cookie') fresh.headers[k] = v;
      await this.#errorHandler(err as Error, req, fresh);
      return finish(fresh);
    }
    return finish(reply);
  }
}

function finish(reply: ReplyLike): RawResponse {
  return { status: reply.statusCode, headers: reply.headers, body: reply.payload };
}

/** The default export mirrors `import Fastify from 'fastify'`. */
export default function Fastify(_opts?: unknown): FastifyLike {
  return new FastifyLike();
}
