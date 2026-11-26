/** ISBN-10 / ISBN-13 validation and conversion. Pure and offline. */

export type IsbnResult =
  | { ok: true; isbn13: string; isbn10: string | null; form: 10 | 13 }
  | { ok: false; reason: string };

export function stripIsbn(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export function isbn10CheckDigit(first9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(first9[i]);
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? 'X' : String(check);
}

export function isbn13CheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

export function isbn10To13(isbn10: string): string {
  const base = `978${isbn10.slice(0, 9)}`;
  return base + isbn13CheckDigit(base);
}

export function isbn13To10(isbn13: string): string | null {
  if (!isbn13.startsWith('978')) return null;
  const base = isbn13.slice(3, 12);
  return base + isbn10CheckDigit(base);
}

export function parseIsbn(input: string): IsbnResult {
  const s = stripIsbn(input);
  if (s === '') return { ok: false, reason: 'Enter an ISBN.' };
  if (/^\d{9}[\dX]$/.test(s)) {
    if (isbn10CheckDigit(s.slice(0, 9)) !== s[9]) {
      return { ok: false, reason: 'ISBN-10 check digit does not match. Re-check the number.' };
    }
    return { ok: true, isbn13: isbn10To13(s), isbn10: s, form: 10 };
  }
  if (/^\d{13}$/.test(s)) {
    if (!s.startsWith('978') && !s.startsWith('979')) {
      return { ok: false, reason: 'ISBN-13 must start with 978 or 979.' };
    }
    if (isbn13CheckDigit(s.slice(0, 12)) !== s[12]) {
      return { ok: false, reason: 'ISBN-13 check digit does not match. Re-check the number.' };
    }
    return { ok: true, isbn13: s, isbn10: isbn13To10(s), form: 13 };
  }
  return {
    ok: false,
    reason: 'An ISBN has 10 or 13 characters (digits, with an X allowed at the end of an ISBN-10).',
  };
}

/** True when the scanned text looks like a bare ISBN barcode (used by the desk to give a helpful hint). */
export function looksLikeIsbn(input: string): boolean {
  const r = parseIsbn(input);
  return r.ok;
}
