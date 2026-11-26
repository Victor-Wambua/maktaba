/** Helpers for reading urlencoded form bodies and query strings without trusting their shape. */

export type Body = Record<string, unknown>;

export function asBody(v: unknown): Body {
  return typeof v === 'object' && v !== null ? (v as Body) : {};
}

export function str(b: Body, key: string, max = 2000): string {
  const v = b[key];
  const s = typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';
  return s.trim().slice(0, max);
}

/** An integer id or whole number, or null when missing or not numeric. */
export function int(b: Body, key: string): number | null {
  const s = str(b, key, 12);
  return /^-?\d{1,9}$/.test(s) ? Number(s) : null;
}

export function id(param: unknown): number | null {
  return typeof param === 'string' && /^\d{1,9}$/.test(param) ? Number(param) : null;
}
