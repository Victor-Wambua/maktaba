import type { FastifyInstance } from 'fastify';
import { authenticate, createSession, destroySession, SESSION_HOURS } from '../../domain/auth.ts';
import { SESSION_COOKIE, cookieHeader, parseCookies } from '../cookies.ts';
import { asBody, str } from '../forms.ts';
import { html } from '../html.ts';
import { icons, logoMark } from '../icons.ts';

function safeNext(next: string): string {
  return next.startsWith('/') &&
    !next.startsWith('//') &&
    !next.includes('\\') &&
    !next.startsWith('/login')
    ? next
    : '/';
}

export function registerAuthRoutes(app: FastifyInstance): void {
  const { db, config } = app.deps;

  const form = (error: string | null, next: string, username = '') =>
    html` <div class="login-wrap">
      <div class="brand-lg">${logoMark}<span>Maktaba</span></div>
      <p class="muted">The library desk for schools, churches and community libraries.</p>
      <div class="card">
        <h1>Sign in</h1>
        ${
          error
            ? html`<div class="notice error" role="alert">
                ${icons.alert}
                <div>${error}</div>
              </div>`
            : ''
        }
        <form method="post" action="/login">
          <input type="hidden" name="next" value="${next}" />
          <div class="field">
            <label for="username">Username</label>
            <input
              id="username"
              name="username"
              type="text"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              required
              autofocus
              value="${username}"
            />
          </div>
          <div class="field">
            <label for="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autocomplete="current-password"
              required
            />
          </div>
          <button class="btn lg block" type="submit">Sign in</button>
        </form>
      </div>
    </div>`;

  app.get('/login', async (req, reply) => {
    const next = safeNext(str(asBody(req.query), 'next', 300));
    if (req.user) return reply.redirect(next);
    return app.view(req, reply, { title: 'Sign in', body: form(null, next) });
  });

  app.post('/login', async (req, reply) => {
    const b = asBody(req.body);
    const username = str(b, 'username', 64);
    const next = safeNext(str(b, 'next', 300));
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (app.throttle.isLocked(key)) {
      return app.view(req, reply, {
        title: 'Sign in',
        status: 429,
        body: form('Too many attempts. Wait a minute and try again.', next, username),
      });
    }
    const user = await authenticate(db, username, str(b, 'password', 200));
    if (!user) {
      app.throttle.fail(key);
      return app.view(req, reply, {
        title: 'Sign in',
        status: 401,
        body: form('Wrong username or password.', next, username),
      });
    }
    app.throttle.clear(key);
    const token = createSession(db, user.id);
    reply.header(
      'Set-Cookie',
      cookieHeader(SESSION_COOKIE, token, {
        secure: config.secureCookies,
        maxAge: SESSION_HOURS * 3600,
      }),
    );
    return reply.redirect(next);
  });

  app.post('/logout', async (req, reply) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) destroySession(db, token);
    reply.header(
      'Set-Cookie',
      cookieHeader(SESSION_COOKIE, '', { secure: config.secureCookies, maxAge: 0 }),
    );
    return reply.redirect('/login');
  });
}
