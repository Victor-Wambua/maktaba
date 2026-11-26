import { parseIsbn } from '../domain/isbn.ts';

export interface BookMetadata {
  title: string;
  authors: string;
  publisher: string;
  year: number | null;
  subjects: string;
  language: string;
}

/** Anything that can turn an ISBN into catalogue fields. Cataloguing by hand always works without one. */
export interface MetadataAdapter {
  readonly name: string;
  readonly enabled: boolean;
  lookupByIsbn(isbn13: string): Promise<BookMetadata | null>;
}

/** The default: lookups are off. Nothing leaves the machine. */
export class DisabledMetadataAdapter implements MetadataAdapter {
  readonly name = 'off';
  readonly enabled = false;
  async lookupByIsbn(): Promise<BookMetadata | null> {
    return null;
  }
}

/** Open Library's "books" API response for one bibkey. Only the fields we read are typed. */
interface OlBook {
  title?: string;
  subtitle?: string;
  authors?: { name?: string }[];
  publishers?: { name?: string }[];
  publish_date?: string;
  subjects?: { name?: string }[];
}

export function mapOpenLibrary(isbn13: string, json: unknown): BookMetadata | null {
  if (typeof json !== 'object' || json === null) return null;
  const entry = (json as Record<string, OlBook>)[`ISBN:${isbn13}`];
  if (!entry || typeof entry.title !== 'string' || !entry.title.trim()) return null;
  const yearMatch = /\b(1[4-9]\d{2}|20\d{2})\b/.exec(entry.publish_date ?? '');
  const names = (list?: { name?: string }[]) =>
    (list ?? []).map((x) => x.name?.trim()).filter((x): x is string => !!x);
  return {
    title: entry.subtitle ? `${entry.title.trim()}: ${entry.subtitle.trim()}` : entry.title.trim(),
    authors: names(entry.authors).join('; '),
    publisher: names(entry.publishers)[0] ?? '',
    year: yearMatch ? Number(yearMatch[1]) : null,
    subjects: names(entry.subjects).slice(0, 5).join('; '),
    language: '',
  };
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/**
 * Real Open Library implementation. It is only constructed when MAKTABA_METADATA=openlibrary, and tests never
 * call it with the network: they inject a fake `fetch` or use FakeMetadataAdapter.
 */
export class OpenLibraryAdapter implements MetadataAdapter {
  readonly name = 'openlibrary';
  readonly enabled = true;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 4000) {
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async lookupByIsbn(isbn13: string): Promise<BookMetadata | null> {
    const parsed = parseIsbn(isbn13);
    if (!parsed.ok) return null;
    const url = `https://openlibrary.org/api/books?bibkeys=ISBN:${parsed.isbn13}&format=json&jscmd=data`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        signal: ctl.signal,
        headers: { 'User-Agent': 'Maktaba (school library system)' },
      });
      if (!res.ok) return null;
      return mapOpenLibrary(parsed.isbn13, await res.json());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Test double: answers from an in-memory fixture table. */
export class FakeMetadataAdapter implements MetadataAdapter {
  readonly name = 'fake';
  readonly enabled = true;
  readonly calls: string[] = [];
  private readonly fixtures: Record<string, BookMetadata>;
  constructor(fixtures: Record<string, BookMetadata>) {
    this.fixtures = fixtures;
  }
  async lookupByIsbn(isbn13: string): Promise<BookMetadata | null> {
    this.calls.push(isbn13);
    return this.fixtures[isbn13] ?? null;
  }
}

export function metadataAdapterFor(mode: string): MetadataAdapter {
  return mode === 'openlibrary' ? new OpenLibraryAdapter() : new DisabledMetadataAdapter();
}
