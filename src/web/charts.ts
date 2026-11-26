import { esc, raw, type Safe } from './html.ts';

export interface ChartDatum {
  label: string;
  value: number;
}

let chartSeq = 0;

/** A top-of-axis value that divides into four whole-number gridline steps. */
const niceMax = (max: number): number => {
  if (max <= 4) return 4;
  const need = max / 4;
  const pow = 10 ** Math.floor(Math.log10(need));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    const step = m * pow;
    if (step >= need && Number.isInteger(step)) return step * 4;
  }
  return Math.ceil(need) * 4;
};

/** Vertical bars as an inline SVG. No script, no external library; sizes are attributes so CSP can stay strict. */
export function columnChart(
  data: ChartDatum[],
  opts: { title: string; desc?: string; width?: number; height?: number; unit?: string },
): Safe {
  const n = ++chartSeq;
  const W = opts.width ?? 640;
  const H = opts.height ?? 240;
  const pad = { t: 22, r: 12, b: 44, l: 40 };
  const max = niceMax(Math.max(1, ...data.map((d) => d.value)));
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const slot = innerW / Math.max(1, data.length);
  const bw = Math.min(56, slot * 0.64);
  const parts: string[] = [];
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    const y = pad.t + innerH - (v / max) * innerH;
    parts.push(
      `<line class="grid-line" x1="${pad.l}" x2="${W - pad.r}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/>`,
    );
    parts.push(
      `<text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${Number.isInteger(v) ? v : v.toFixed(1)}</text>`,
    );
  }
  data.forEach((d, i) => {
    const h = (d.value / max) * innerH;
    const x = pad.l + slot * i + (slot - bw) / 2;
    const y = pad.t + innerH - h;
    parts.push(
      `<rect class="bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="3"><title>${esc(d.label)}: ${d.value}${opts.unit ? ` ${esc(opts.unit)}` : ''}</title></rect>`,
    );
    parts.push(
      `<text class="val" x="${(x + bw / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${d.value}</text>`,
    );
    const label = d.label.length > 14 && data.length > 6 ? `${d.label.slice(0, 13)}…` : d.label;
    parts.push(
      `<text x="${(x + bw / 2).toFixed(1)}" y="${H - pad.b + 16}" text-anchor="middle">${esc(label)}</text>`,
    );
  });
  return raw(
    `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="c${n}-t c${n}-d"><title id="c${n}-t">${esc(opts.title)}</title><desc id="c${n}-d">${esc(opts.desc ?? opts.title)}</desc>${parts.join('')}</svg>`,
  );
}

/** Horizontal bars with the label on the left: good for long titles. */
export function hBars(
  data: ChartDatum[],
  opts: { title: string; width?: number; labelWidth?: number },
): Safe {
  const W = opts.width ?? 640;
  const L = opts.labelWidth ?? 230;
  const row = 28;
  const H = data.length * row + 8;
  const max = Math.max(1, ...data.map((d) => d.value));
  const parts = data.map((d, i) => {
    const y = 4 + i * row;
    const w = ((W - L - 48) * d.value) / max;
    const label = d.label.length > 34 ? `${d.label.slice(0, 33)}…` : d.label;
    return `<text x="${L - 8}" y="${y + 16}" text-anchor="end">${esc(label)}</text><rect class="bar" x="${L}" y="${y + 3}" width="${w.toFixed(1)}" height="18" rx="3"><title>${esc(d.label)}: ${d.value}</title></rect><text class="val" x="${(L + w + 6).toFixed(1)}" y="${y + 16}">${d.value}</text>`;
  });
  return raw(
    `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title)}"><title>${esc(opts.title)}</title>${parts.join('')}</svg>`,
  );
}
