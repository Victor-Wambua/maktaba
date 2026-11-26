import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type preHandlerHookHandler,
} from 'fastify';
import fastifyStatic from '@fastify/static';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import { fileURLToPath } from 'node:url';
import type { Config, Clock } from '../config.ts';
import type { Db } from '../db/index.ts';
import { RuleError, type Actor, type Ctx } from '../domain/context.ts';
import { sessionUser, LoginThrottle } from '../domain/auth.ts';
import { PermissionError, can, type Permission } from '../domain/permissions.ts';
import { getSetting, loadCalendar, loadSettings } from '../domain/settings.ts';
import type { MetadataAdapter } from '../metadata/adapter.ts';
import { SESSION_COOKIE, FLASH_COOKIE, cookieHeader, parseCookies } from './cookies.ts';
import { html, type Safe } from './html.ts';
import { page, type Flash, type FlashKind } from './layout.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerHomeRoutes } from './routes/home.ts';
import { registerDeskRoutes } from './routes/desk.ts';
import { registerCatalogueRoutes } from './routes/catalogue.ts';
import { registerMemberRoutes } from './routes/members.ts';
import { registerHoldsAndFinesRoutes } from './routes/holds-fines.ts';
import { registerReportRoutes } from './routes/reports.ts';
import { registerInventoryRoutes } from './routes/inventory.ts';
import { registerAdminRoutes } from './routes/admin.ts';

export interface AppDeps {
  db: Db;
  config: Config;
  clock: Clock;
  metadata: MetadataAdapter;
}

export type SessionUser = Actor & { display_name: string };

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
    ctx(): Ctx;
  }
  interface FastifyInstance {
    view(
      req: FastifyRequest,
      reply: FastifyReply,
      o: { title: string; active?: string; body: Safe; status?: number },
    ): FastifyReply;
    guard(perm: Permission): preHandlerHookHandler;
    flash(reply: FastifyReply, kind: FlashKind, message: string): void;
    deps: AppDeps;
    throttle: LoginThrottle;
  }
}

const PUBLIC_PREFIXES = ['/login', '/css/', '/js/', '/vendor/', '/favicon.svg', '/healthz'];

export function setFlash(
  reply: FastifyReply,
  secure: boolean,
  kind: FlashKind,
  message: string,
): void {
  reply.header(
    'Set-Cookie',
    cookieHeader(FLASH_COOKIE, JSON.stringify({ kind, message: message.slice(0, 400) }), {
      secure,
      maxAge: 60,
    }),
  );
}

function readFlash(req: FastifyRequest, reply: FastifyReply, secure: boolean): Flash | null {
  const raw = parseCookies(req.headers.cookie)[FLASH_COOKIE];
  if (!raw) return null;
  reply.header('Set-Cookie', cookieHeader(FLASH_COOKIE, '', { secure, maxAge: 0 }));
  try {
    const f = JSON.parse(raw) as Flash;
    if (['ok', 'warn', 'error', 'info'].includes(f.kind) && typeof f.message === 'string') return f;
  } catch {
    /* ignore */
  }
  return null;
}

export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, config, clock } = deps;
  const app = Fastify({ logger: false, bodyLimit: 3 * 1024 * 1024, trustProxy: false });
  const throttle = new LoginThrottle(5, 60_000);

  await app.register(formbody);
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 10 } });
  await app.register(fastifyStatic, {
    root: fileURLToPath(new URL('../../public/', import.meta.url)),
    wildcard: false,
    cacheControl: true,
    maxAge: '10m',
  });

  app.decorateRequest('user', null);
  app.decorateRequest('ctx', function (this: FastifyRequest): Ctx {
    if (!this.user) throw new Error('ctx() called without a signed-in user');
    return {
      db,
      today: clock.today(),
      now: clock.timestamp(),
      actor: { id: this.user.id, username: this.user.username, role: this.user.role },
    };
  });

  // ---- Security headers, CSRF guard, session ------------------------------------------------------------
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');

    const path = req.url.split('?')[0] as string;
    const isPublic = PUBLIC_PREFIXES.some(
      (p) =>
        path === p ||
        path.startsWith(p.endsWith('/') ? p : `${p}/`) ||
        path === p.replace(/\/$/, ''),
    );
    if (!isPublic || path.startsWith('/login')) reply.header('Cache-Control', 'no-store');

    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
      const origin = req.headers.origin;
      const site = req.headers['sec-fetch-site'];
      // Browsers say where a request came from. Sec-Fetch-Site is authoritative when present (Origin can be
      // "null" for same-origin forms under some referrer policies); otherwise fall back to comparing Origin.
      const crossOrigin =
        site !== undefined
          ? site !== 'same-origin' && site !== 'none'
          : origin !== undefined && safeHost(origin) !== req.headers.host;
      if (crossOrigin) {
        return reply.code(403).type('text/plain').send('Cross-site request blocked.');
      }
    }

    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    req.user = token ? sessionUser(db, token) : null;
    if (!req.user && !isPublic) {
      if (req.headers['hx-request']) return reply.header('HX-Redirect', '/login').code(204).send();
      return reply.redirect(`/login?next=${encodeURIComponent(req.url.slice(0, 200))}`);
    }
  });

  // ---- Rendering helpers --------------------------------------------------------------------------------
  const view = (
    req: FastifyRequest,
    reply: FastifyReply,
    o: { title: string; active?: string; body: Safe; status?: number },
  ): FastifyReply => {
    const settings = loadSettings(db);
    const out = page({
      title: o.title,
      active: o.active,
      user: req.user,
      today: clock.today(),
      calendar: req.user ? loadCalendar(db) : undefined,
      demoClock: config.todayOverride !== null,
      flash: readFlash(req, reply, config.secureCookies),
      body: o.body,
      schoolName: settings.schoolName,
      sampleData: getSetting(db, 'sample_data') === '1',
    });
    return reply
      .code(o.status ?? 200)
      .type('text/html; charset=utf-8')
      .send(out);
  };
  app.decorate('view', view);

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof PermissionError) return forbidden(req, reply);
    if (err instanceof RuleError) {
      return view(req, reply, {
        title: 'Cannot do that',
        status: 422,
        body: html`<div class="notice error" role="alert">
            <div><strong>That is not allowed</strong>${err.message}</div>
          </div>
          <p><a href="/">Back to the home page</a></p>`,
      });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply
        .code(err.statusCode)
        .type('text/plain')
        .send(err.statusCode === 413 ? 'That upload is too large.' : 'Bad request.');
    }
    console.error(err);
    return view(req, reply, {
      title: 'Something went wrong',
      status: 500,
      body: html`<h1>Something went wrong</h1>
        <p>The error has been logged. Nothing was changed. Please try again.</p>`,
    });
  });

  function forbidden(req: FastifyRequest, reply: FastifyReply) {
    return view(req, reply, {
      title: 'Not allowed',
      status: 403,
      body: html`<h1>Not allowed</h1>
        <p>Your role does not have access to this page. Ask an administrator if you need it.</p>
        <p><a href="/">Back to the home page</a></p>`,
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if (!req.user) return reply.code(404).type('text/plain').send('Not found.');
    return view(req, reply, {
      title: 'Not found',
      status: 404,
      body: html`<h1>Page not found</h1>
        <p>That page does not exist.</p>
        <p><a href="/">Back to the home page</a></p>`,
    });
  });

  app.decorate('guard', (perm: Permission): preHandlerHookHandler => async (req, reply) => {
    if (!req.user || !can(req.user.role, perm)) return forbidden(req, reply);
  });
  app.decorate('flash', (reply: FastifyReply, kind: FlashKind, message: string) =>
    setFlash(reply, config.secureCookies, kind, message),
  );
  app.decorate('deps', deps);
  app.decorate('throttle', throttle);

  app.get('/healthz', async () => ({ ok: true }));

  for (const reg of [
    registerAuthRoutes,
    registerHomeRoutes,
    registerDeskRoutes,
    registerCatalogueRoutes,
    registerMemberRoutes,
    registerHoldsAndFinesRoutes,
    registerReportRoutes,
    registerInventoryRoutes,
    registerAdminRoutes,
  ]) {
    reg(app);
  }
  return app;
}

function safeHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return '';
  }
}
