import qrcode from 'qrcode-generator';

/**
 * Renders text as a QR code, server-side, as an inline SVG path. Uses currentColor so it follows the print or
 * dark-mode text colour, and a 3-module quiet zone.
 */
export function qrSvg(text: string, label = 'QR code'): string {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 3;
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      let end = c;
      while (end < n && qr.isDark(r, end)) end++;
      d += `M${c + quiet} ${r + quiet}h${end - c}v1h-${end - c}z`;
      c = end;
    }
  }
  const size = n + quiet * 2;
  const safe = label.replace(/[<>&"]/g, '');
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${safe}" shape-rendering="crispEdges"><path d="${d}" fill="currentColor"/></svg>`;
}

/** The module matrix, exposed so tests can check the three finder patterns without a decoder. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}
