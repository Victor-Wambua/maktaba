import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DisabledMetadataAdapter,
  FakeMetadataAdapter,
  OpenLibraryAdapter,
  mapOpenLibrary,
  metadataAdapterFor,
} from '../src/metadata/adapter.ts';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/openlibrary-9780140449136.json', import.meta.url), 'utf8'),
) as unknown;

describe('metadata adapters', () => {
  it('is disabled by default and never answers', async () => {
    const a = metadataAdapterFor('off');
    assert.ok(a instanceof DisabledMetadataAdapter);
    assert.equal(a.enabled, false);
    assert.equal(await a.lookupByIsbn(), null);
    assert.ok(metadataAdapterFor('anything else') instanceof DisabledMetadataAdapter);
  });

  it('only builds the real adapter when asked for it', () => {
    assert.ok(metadataAdapterFor('openlibrary') instanceof OpenLibraryAdapter);
  });

  it('maps an Open Library response to catalogue fields', () => {
    const m = mapOpenLibrary('9780140449136', fixture);
    assert.deepEqual(m, {
      title: 'Crime and punishment',
      authors: 'Fiodor Dostoievski',
      publisher: 'Penguin',
      year: 2003,
      subjects: 'English Translations; Russian literature; Fiction',
      language: '',
    });
  });

  it('returns null for empty, malformed or titleless responses', () => {
    assert.equal(mapOpenLibrary('9780140449136', {}), null);
    assert.equal(mapOpenLibrary('9780140449136', null), null);
    assert.equal(mapOpenLibrary('9780140449136', 'nope'), null);
    assert.equal(mapOpenLibrary('9780140449136', { 'ISBN:9780140449136': { title: '  ' } }), null);
  });

  it('joins a subtitle and parses the year from a long date', () => {
    const m = mapOpenLibrary('9780306406157', {
      'ISBN:9780306406157': { title: 'Main', subtitle: 'Sub', publish_date: 'March 5, 1999' },
    });
    assert.equal(m?.title, 'Main: Sub');
    assert.equal(m?.year, 1999);
  });

  it('the real adapter calls the injected fetch with the ISBN, never the network', async () => {
    const seen: string[] = [];
    const adapter = new OpenLibraryAdapter(async (url) => {
      seen.push(url);
      return { ok: true, json: async () => fixture };
    });
    const m = await adapter.lookupByIsbn('9780140449136');
    assert.equal(m?.title, 'Crime and punishment');
    assert.equal(seen.length, 1);
    assert.match(
      seen[0] as string,
      /^https:\/\/openlibrary\.org\/api\/books\?bibkeys=ISBN:9780140449136&/,
    );
  });

  it('the real adapter rejects invalid ISBNs without calling out, and survives failures', async () => {
    let calls = 0;
    const failing = new OpenLibraryAdapter(async () => {
      calls++;
      throw new Error('offline');
    });
    assert.equal(await failing.lookupByIsbn('1234567890123'), null);
    assert.equal(calls, 0);
    assert.equal(await failing.lookupByIsbn('9780140449136'), null);
    const notOk = new OpenLibraryAdapter(async () => ({ ok: false, json: async () => ({}) }));
    assert.equal(await notOk.lookupByIsbn('9780140449136'), null);
  });

  it('the fake adapter answers from fixtures and records calls', async () => {
    const fake = new FakeMetadataAdapter({
      '9780140449136': {
        title: 'T',
        authors: 'A',
        publisher: 'P',
        year: 2000,
        subjects: '',
        language: 'English',
      },
    });
    assert.equal((await fake.lookupByIsbn('9780140449136'))?.title, 'T');
    assert.equal(await fake.lookupByIsbn('9780306406157'), null);
    assert.deepEqual(fake.calls, ['9780140449136', '9780306406157']);
  });
});
