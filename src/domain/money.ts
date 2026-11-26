/** Money is always an integer number of Kenya shillings. There are no floats anywhere near a fine. */

export function formatKes(amount: number): string {
  if (!Number.isInteger(amount)) throw new TypeError('KES amounts must be integers');
  const sign = amount < 0 ? '-' : '';
  return `${sign}KES ${Math.abs(amount).toLocaleString('en-KE')}`;
}

/** Parses user input such as "50", "1,200" or "KES 50". Returns null if it is not a whole shilling amount. */
export function parseKes(input: string): number | null {
  const cleaned = input
    .trim()
    .replace(/^kes\s*/i, '')
    .replace(/,/g, '');
  if (!/^\d{1,9}$/.test(cleaned)) return null;
  return Number(cleaned);
}
