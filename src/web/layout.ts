import { closedReason, type SchoolCalendar } from '../domain/calendar.ts';
import type { Actor } from '../domain/context.ts';
import { formatDate } from '../domain/dates.ts';
import { can, type Permission } from '../domain/permissions.ts';
import { html, join, raw, type Safe } from './html.ts';
import { icons, logoMark } from './icons.ts';

export type FlashKind = 'ok' | 'warn' | 'error' | 'info';
export interface Flash {
  kind: FlashKind;
  message: string;
}

export interface PageOptions {
  title: string;
  active?: string;
  user?: (Actor & { display_name: string }) | null;
  today: string;
  calendar?: SchoolCalendar;
  demoClock?: boolean;
  flash?: Flash | null;
  body: Safe;
  schoolName?: string;
  sampleData?: boolean;
}

interface NavItem {
  key: string;
  href: string;
  label: string;
  icon: string;
  perm: Permission;
}

const NAV: NavItem[] = [
  { key: 'desk', href: '/desk', label: 'Desk', icon: 'scan', perm: 'desk.use' },
  {
    key: 'catalogue',
    href: '/catalogue',
    label: 'Catalogue',
    icon: 'book',
    perm: 'catalogue.view',
  },
  { key: 'members', href: '/members', label: 'Members', icon: 'users', perm: 'members.view' },
  {
    key: 'holds',
    href: '/reservations',
    label: 'Holds',
    icon: 'bookmark',
    perm: 'reservations.manage',
  },
  { key: 'fines', href: '/fines', label: 'Fines', icon: 'coin', perm: 'fines.view' },
  { key: 'reports', href: '/reports', label: 'Reports', icon: 'chart', perm: 'reports.view' },
  {
    key: 'inventory',
    href: '/inventory',
    label: 'Shelf check',
    icon: 'shelf',
    perm: 'inventory.run',
  },
  { key: 'admin', href: '/settings', label: 'Admin', icon: 'gear', perm: 'settings.edit' },
];

export const flashBlock = (f: Flash | null | undefined): Safe =>
  f
    ? html`<div class="notice ${f.kind}" role="${f.kind === 'error' ? 'alert' : 'status'}">
        ${f.kind === 'ok' ? icons.check : f.kind === 'error' || f.kind === 'warn' ? icons.alert : icons.search}
        <div>${f.message}</div>
      </div>`
    : raw('');

export function page(o: PageOptions): string {
  const items = o.user ? NAV.filter((n) => can(o.user!.role, n.perm)) : [];
  const reason = o.calendar ? closedReason(o.calendar, o.today) : null;
  const dayPill = o.calendar
    ? reason
      ? html`<span class="pill warn" title="Fines do not accrue and loans roll forward today"
          >Closed: ${reason}</span
        >`
      : html`<span class="pill ok">School open</span>`
    : raw('');
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta
          name="htmx-config"
          content='{"allowEval":false,"includeIndicatorStyles":false,"historyCacheSize":0,"selfRequestsOnly":true}'
        />
        <title>${o.title} · Maktaba</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/css/app.css" />
        <script src="/vendor/htmx.min.js" defer></script>
        <script src="/js/app.js" defer></script>
      </head>
      <body>
        <a class="skip-link" href="#main">Skip to content</a>
        <header class="topbar no-print">
          <div class="topbar-inner">
            <a class="brand" href="/">${logoMark}<span>Maktaba</span></a>
            ${
              o.user
                ? html`<nav class="nav" aria-label="Main">
                      ${join(
                        items.map(
                          (n) =>
                            html`<a
                              href="${n.href}"
                              ${o.active === n.key ? raw('aria-current="page"') : ''}
                              >${icons[n.icon]}${n.label}</a
                            >`,
                        ),
                      )}
                    </nav>
                    <div class="userbox">
                      ${dayPill}
                      <span
                        >${o.user.display_name}
                        <span class="muted-on-dark">(${o.user.role})</span></span
                      >
                      <form method="post" action="/logout">
                        <button class="btn ghost sm" type="submit">Sign out</button>
                      </form>
                    </div>`
                : ''
            }
          </div>
        </header>
        <main id="main">${flashBlock(o.flash)} ${o.body}</main>
        <footer class="footer no-print">
          ${o.schoolName ?? 'Maktaba'} · ${formatDate(o.today)}${o.demoClock ? ' (demo clock)' : ''}
          ${o.sampleData ? '· Sample data is synthetic' : ''}
        </footer>
      </body>
    </html>`.value;
}

export function pageHead(title: string, opts: { crumbs?: Safe; actions?: Safe } = {}): Safe {
  return html`<div class="page-head">
    <div>
      ${opts.crumbs ? html`<div class="crumbs">${opts.crumbs}</div>` : ''}
      <h1>${title}</h1>
    </div>
    ${opts.actions ? html`<div class="actions no-print">${opts.actions}</div>` : ''}
  </div>`;
}

export function emptyState(iconName: string, text: string, action?: Safe): Safe {
  return html`<div class="empty">
    ${icons[iconName]}
    <p>${text}</p>
    ${action ?? ''}
  </div>`;
}
