/** Tiny HTML templating: everything interpolated is escaped unless it is already a Safe value. */

export class Safe {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

export const raw = (s: string): Safe => new Safe(s);

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c] as string);
}

export type Html = Safe;
type Value = Safe | string | number | boolean | null | undefined | Value[];

function render(v: Value): string {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof Safe) return v.value;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export function html(strings: TemplateStringsArray, ...values: Value[]): Safe {
  let out = strings[0] as string;
  for (let i = 0; i < values.length; i++)
    out += render(values[i] as Value) + (strings[i + 1] as string);
  return new Safe(out);
}

export const join = (items: Safe[], sep = ''): Safe =>
  new Safe(items.map((i) => i.value).join(sep));
