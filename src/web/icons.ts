import { raw, type Safe } from './html.ts';

const svg = (inner: string, cls = 'icon') =>
  raw(
    `<svg class="${cls}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`,
  );

export const icons: Record<string, Safe> = {
  scan: svg(
    '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M7 9v6M10 9v6M13 9v6M16 9v6"/>',
  ),
  book: svg(
    '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"/>',
  ),
  users: svg(
    '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c.4-3.3 3-5 6-5s5.6 1.7 6 5"/><path d="M16 5.2a3 3 0 0 1 0 5.6M18 15.4c1.8.6 2.8 2.2 3 4.6"/>',
  ),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  coin: svg(
    '<circle cx="12" cy="12" r="9"/><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.2 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.2 0-2.3-.4-2.9-1.3M12 6.5V8M12 16v1.5"/>',
  ),
  chart: svg('<path d="M4 20V4M4 20h16"/><path d="M8 16v-4M12 16V8M16 16v-6"/>'),
  shelf: svg('<path d="M4 20h16M4 11h16M6 20V4h4v7M12 11V6h4v5"/>'),
  gear: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
  ),
  print: svg(
    '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2"/><path d="M7 14h10v6H7z"/>',
  ),
  check: svg('<path d="M5 12.5l4.2 4.2L19 7"/>'),
  alert: svg('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  download: svg('<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>'),
  upload: svg('<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 20h14"/>'),
  bookmark: svg('<path d="M7 4h10v16l-5-3.5L7 20z"/>'),
  sound: svg(
    '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  ),
  mute: svg('<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M16 9.5l4 5M20 9.5l-4 5"/>'),
};

/** The Maktaba mark: an open book whose ribbon is a bookmark. Uses the page's colours, so it works in dark mode. */
export const logoMark = raw(
  `<svg class="logo-mark" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false"><rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="var(--logo-bg)"/><path d="M7 9.5c3-1.3 6-1 9 1 3-2 6-2.3 9-1v13c-3-1.3-6-1-9 1-3-2-6-2.3-9-1z" fill="none" stroke="var(--logo-fg)" stroke-width="1.6" stroke-linejoin="round"/><path d="M16 10.5v13" stroke="var(--logo-fg)" stroke-width="1.6"/><path d="M21 8.5v6.5l2-1.5 2 1.5V9.2" fill="var(--logo-accent)"/></svg>`,
);
