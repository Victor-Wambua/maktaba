/**
 * The app writes root-relative URLs ("/desk"). On GitHub Pages it lives under a sub-path, so every URL the app
 * emits gets that sub-path put in front on the way out, and it is removed again from incoming requests.
 */
const URL_ATTRS =
  /(\s(?:href|src|action|formaction|hx-get|hx-post|hx-put|hx-patch|hx-delete)=)(["'])\/(?!\/)/g;

export function prefixHtml(html: string, base: string): string {
  return html.replace(URL_ATTRS, `$1$2${base}/`);
}

export function prefixUrl(url: string, base: string): string {
  return url.startsWith('/') && !url.startsWith('//') ? base + url : url;
}

/** Headers whose value is a URL the browser or htmx will follow. */
export const URL_HEADERS = [
  'location',
  'hx-redirect',
  'hx-location',
  'hx-push-url',
  'hx-replace-url',
];

export const esc = (s: string): string =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );

/** Only same-site paths inside the app are allowed as a place to return to. */
export function safeNext(next: string | undefined): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/__demo')
    ? next.slice(0, 300)
    : '/';
}
